// Small status chip, as in the portal: solid colour, bold text.
const TONES = {
  ok: "bg-badge-ok text-white",
  warn: "bg-badge-warn text-ink",
  bad: "bg-badge-bad text-white",
  brand: "bg-brand text-brand-ink",
} as const;

export type Tone = keyof typeof TONES;

export function Tag({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return <span data-tone={tone} className={`inline-block whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ${TONES[tone]}`}>{children}</span>;
}
