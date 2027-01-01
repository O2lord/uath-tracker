import "server-only";
import { randomUUID } from "node:crypto";
import type { TransactionSql } from "postgres";
import { sql } from "../db/client";
import { can } from "../auth/permissions";
import type { Session } from "../auth/session";
import { deleteObject, putObject } from "../storage/s3";

// Staff chat and complaints (db/migrations/20261230000200_chat.sql). Every read and write checks chat_visible, so a
// person only ever reaches their own conversations.

export class ChatError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export type ThreadKind = "direct" | "location" | "complaint";

export interface ThreadRow {
  id: number;
  kind: ThreadKind;
  status: "open" | "closed";
  title: string;
  preview: string;
  at: string;
  unread: number;
  /** Admin or assigned to complaints: may reopen a closed one. */
  handles: boolean;
}

const MAX_FILE = 5 * 1024 * 1024;
const MAX_FILES = 5;
const FILE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The people who may choose who sees complaints. */
export const canSetHandlers = (session: Session) => can(session.role, "manage_users");

/** The conversations this person can see, newest first; with `only`, just that one (or nothing). */
export async function listThreads(userId: string, only: number | null = null): Promise<ThreadRow[]> {
  const q = sql();
  return q<ThreadRow[]>`
    select t.id, t.kind, t.status, to_json(t.updated_at) #>> '{}' as at,
      case t.kind
        when 'direct' then case when t.created_by = me.id then p.name else c.name end
        when 'location' then l.name || ' · from ' || c.name
        else 'Complaint · ' || c.name
      end as title,
      coalesce((select coalesce(nullif(m.body, ''), (select f.file_name from consumables.chat_files f
                                                      where f.message_id = m.id order by f.id limit 1))
                from consumables.chat_messages m
                where m.thread_id = t.id order by m.id desc limit 1), '') as preview,
      (select count(*)::int from consumables.chat_messages m where m.thread_id = t.id and m.sender_id <> me.id
        and m.id > coalesce((select r.last_message_id from consumables.chat_reads r
                             where r.thread_id = t.id and r.user_id = me.id), 0)) as unread,
      (me.role::text = 'ADMIN' or 'ADMIN' = any(me.extra_role_codes)
        or exists (select 1 from consumables.chat_complaint_handlers h
                   where h.user_id = me.id or h.role_code = me.role::text or h.role_code = any(me.extra_role_codes))) as handles
    from consumables.chat_threads t
    join consumables.users me on me.id = ${userId}
    join consumables.users c on c.id = t.created_by
    left join consumables.users p on p.id = t.peer_id
    left join consumables.locations l on l.id = t.location_id
    where consumables.chat_visible(t, me) and (${only}::int is null or t.id = ${only}::int)
    order by t.updated_at desc
    limit 60`;
}

async function requireThread(userId: string, id: number): Promise<ThreadRow> {
  const [thread] = Number.isSafeInteger(id) && id > 0 ? await listThreads(userId, id) : [];
  if (!thread) throw new ChatError("Conversation not found", 404);
  return thread;
}

/** One conversation with its latest messages, which also marks it read. */
export async function openThread(userId: string, id: number) {
  const thread = await requireThread(userId, id);
  const q = sql();
  const messages = await q<{ id: number; mine: boolean; sender: string; body: string; files: { id: number; name: string; type: string }[]; at: string }[]>`
    select m.id, m.sender_id = ${userId} as mine, u.name as sender, m.body,
      coalesce((select json_agg(json_build_object('id', f.id, 'name', f.file_name, 'type', f.file_type) order by f.id)
                from consumables.chat_files f where f.message_id = m.id), '[]') as files,
      to_json(m.created_at) #>> '{}' as at
    from consumables.chat_messages m join consumables.users u on u.id = m.sender_id
    where m.thread_id = ${id}
    order by m.id desc limit 200`;
  const last = messages[0]?.id;
  if (last) {
    await q`insert into consumables.chat_reads (thread_id, user_id, last_message_id) values (${id}, ${userId}, ${last})
      on conflict (thread_id, user_id) do update set last_message_id = greatest(chat_reads.last_message_id, excluded.last_message_id)`;
  }
  return { thread: { ...thread, unread: 0 }, messages: [...messages].reverse() };
}

export interface NewMessage {
  /** Replying. Leave out to start a conversation. */
  threadId?: number;
  kind?: ThreadKind;
  peerId?: string;
  locationId?: string;
  body: string;
  files: File[];
}

export async function sendMessage(userId: string, input: NewMessage): Promise<number> {
  const body = input.body.trim();
  const { files } = input;
  if (!body && !files.length) throw new ChatError("Type a message or attach a file.");
  if (body.length > 2000) throw new ChatError("Keep the message under 2000 characters.");
  if (files.length > MAX_FILES) throw new ChatError(`Attach up to ${MAX_FILES} files.`);
  if (files.some((file) => file.size > MAX_FILE || !FILE_TYPES.has(file.type))) {
    throw new ChatError("Attach JPG, PNG, WebP or PDF files of 5 MB or less each.");
  }
  if (input.threadId !== undefined) await requireThread(userId, input.threadId);

  const stored: { key: string; name: string; type: string }[] = [];
  try {
    for (const file of files) {
      const key = `chat-${randomUUID()}`;
      await putObject(key, new Uint8Array(await file.arrayBuffer()), file.type);
      stored.push({ key, name: file.name.slice(0, 200), type: file.type });
    }
    return await sql().begin(async (tx) => {
      const threadId = input.threadId ?? (await createThread(tx, userId, input));
      const [message] = await tx<{ id: number }[]>`
        insert into consumables.chat_messages (thread_id, sender_id, body) values (${threadId}, ${userId}, ${body}) returning id`;
      for (const file of stored) {
        await tx`insert into consumables.chat_files (message_id, file_key, file_name, file_type)
          values (${message!.id}, ${file.key}, ${file.name}, ${file.type})`;
      }
      // A closed complaint takes no more messages. This update is also what tells open tabs.
      const [open] = await tx`update consumables.chat_threads set updated_at = now()
        where id = ${threadId} and status = 'open' returning id`;
      if (!open) throw new ChatError("This complaint is closed.", 409);
      return threadId;
    });
  } catch (err) {
    for (const file of stored) await deleteObject(file.key);
    throw err;
  }
}

async function createThread(tx: TransactionSql, userId: string, input: NewMessage): Promise<number> {
  if (input.kind === "complaint") {
    const [row] = await tx<{ id: number }[]>`
      insert into consumables.chat_threads (kind, created_by) values ('complaint', ${userId}) returning id`;
    return row!.id;
  }
  if (input.kind === "location" && input.locationId && UUID.test(input.locationId)) {
    const [row] = await tx<{ id: number }[]>`
      insert into consumables.chat_threads (kind, created_by, location_id)
      select 'location', ${userId}, id from consumables.locations where id = ${input.locationId} and active
      returning id`;
    if (row) return row.id;
  }
  if (input.kind === "direct" && input.peerId && UUID.test(input.peerId) && input.peerId !== userId) {
    const [row] = await tx<{ id: number }[]>`
      insert into consumables.chat_threads (kind, created_by, peer_id)
      select 'direct', ${userId}, id from consumables.users where id = ${input.peerId} and active
      on conflict (least(created_by, peer_id), greatest(created_by, peer_id)) where kind = 'direct'
      do update set updated_at = now()
      returning id`;
    if (row) return row.id;
  }
  throw new ChatError("Choose who to send this to.");
}

export async function setComplaintStatus(userId: string, id: number, status: "open" | "closed") {
  const thread = await requireThread(userId, id);
  if (thread.kind !== "complaint") throw new ChatError("Only complaints can be closed.");
  if (status === "open" && !thread.handles) {
    throw new ChatError("Only an admin or someone assigned to complaints can reopen it.", 403);
  }
  await sql()`update consumables.chat_threads set status = ${status} where id = ${id}`;
}

/** One attachment, if this person can see its conversation. */
export async function attachment(userId: string, fileId: number) {
  const [row] = await sql()<{ key: string; name: string; type: string; threadId: number }[]>`
    select f.file_key as key, f.file_name as name, f.file_type as type, m.thread_id as "threadId"
    from consumables.chat_files f join consumables.chat_messages m on m.id = f.message_id
    where f.id = ${fileId}`;
  if (!row) throw new ChatError("File not found", 404);
  await requireThread(userId, row.threadId);
  return row;
}

/** Active locations, and the active people at one of them whose name or staff ID matches. */
export async function findPeople(userId: string, locationId: string | null, search: string) {
  const q = sql();
  const locations = await q<{ id: string; name: string }[]>`
    select id::text as id, name from consumables.locations where active order by name`;
  const at = locationId && UUID.test(locationId) ? locationId : null;
  const like = `%${search.trim().replace(/[\\%_]/g, "\\$&")}%`;
  // Without a location, a search of at least two letters covers everyone (used to pick complaint handlers).
  const people =
    at || search.trim().length >= 2
      ? await q<{ id: string; name: string; staffId: string }[]>`
          select id::text as id, name, staff_id as "staffId" from consumables.users
          where active and id <> ${userId}
            and (${at}::uuid is null or home_location_id = ${at}::uuid or ${at}::uuid = any(extra_location_ids))
            and (name ilike ${like} or staff_id ilike ${like})
          order by name limit 30`
      : [];
  return { locations, people };
}

export async function getHandlers() {
  const q = sql();
  const roles = await q<{ code: string; name: string; selected: boolean }[]>`
    select r.code, r.name, (h.role_code is not null) as selected
    from consumables.roles r left join consumables.chat_complaint_handlers h on h.role_code = r.code
    where r.code <> 'ADMIN' order by r.name`;
  const people = await q<{ id: string; name: string }[]>`
    select u.id::text as id, u.name from consumables.chat_complaint_handlers h
    join consumables.users u on u.id = h.user_id order by u.name`;
  return { roles: [...roles], people: [...people] };
}

/** Replaces the whole list of complaint handlers. */
export async function saveHandlers(roleCodes: string[], userIds: string[]) {
  await sql().begin(async (tx) => {
    await tx`delete from consumables.chat_complaint_handlers`;
    for (const code of new Set(roleCodes)) {
      await tx`insert into consumables.chat_complaint_handlers (role_code) select code from consumables.roles where code = ${code}`;
    }
    for (const id of new Set(userIds)) {
      if (!UUID.test(id)) continue;
      await tx`insert into consumables.chat_complaint_handlers (user_id) select id from consumables.users where id = ${id}`;
    }
  });
}
