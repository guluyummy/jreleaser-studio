<!-- tone-ui:start -->
## Tone UI v1.3 Guardrails (SSOT: https://tonenote.chendahuang.com)

- **P0 (Veto)**: `P0-01` Cut non-essentials · `P0-02` 1 concern/screen · `P0-03` Work first; silent defaults · `P0-04` Space > borders; overlay glass · `P0-05` 1 CTA; 90/9/1 · `P0-06` Icons/form before prose · `P0-07` No filler/`01 ·`/`Acme`; `<Verb> <Obj>`.
- **P1 (Floor)**: `P1-08` `⌘K`/`Esc`/`Delete`≠`Remove` · `P1-09` `<=250ms` top-align `tabular-nums` · `P1-10` No `alert`/`confirm`, Undo · `P1-11` AA `>=12px` `.tone-focus` `44px` `16px` IME.
- **Context**: Run `node ~/.agents/skills/tone-ui/scripts/tone.mjs start` | `lite` | `principles` (caps: <=2 L1/8KB, <=4 APIs/10KB, 1 recipe). Never dump `tokens.css`/`docs/*`.
- **Redlines**: `--tone-*` only, `400/500/600`, `>=12px`, no `transition-all`/`@radix-ui/*`/`asChild`, no raw controls (`TONE-019`) or nested cards (`TONE-020`).
- **Gate**: `node ~/.agents/skills/tone-ui/scripts/tone.mjs audit src/ --align --receipt` (`MUST: 0`, `TONE-001`–`TONE-024`) + `verify --review-pack --motion`.
<!-- tone-ui:end -->
