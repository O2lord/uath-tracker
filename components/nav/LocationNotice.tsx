/** Shown in place of a page that needs a different kind of work location (a store, an outlet or a lab): centred, so it is hard to miss. */
export function LocationNotice({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <div role="status" className="w-full max-w-2xl rounded-2xl border border-line bg-surface px-8 py-12 text-center shadow-sm">
        <h2 className="text-2xl font-semibold">{title}</h2>
        <p className="mx-auto mt-4 max-w-lg text-base leading-relaxed text-muted">{children}</p>
      </div>
    </div>
  );
}
