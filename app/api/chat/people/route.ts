import { findPeople } from "@/server/services/chat.service";
import { chatRoute } from "../respond";

/** Locations, and the people at one of them matching the search. */
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  return chatRoute(async (session) => {
    const { locations, people } = await findPeople(session.userId, query.get("location"), query.get("q") ?? "");
    return { locations: [...locations], people: [...people] };
  });
}
