# Muster UI Design Language

Normative for every UI change in `src/web/`. If a rule here conflicts with
existing markup, the rule wins and the markup is the bug.

## 1. Core principles

1. **Colour is named by function, never by hue.** `success`, `warning`,
   `danger`, `info`, `brand`, `neutral`. What hue those resolve to depends on
   the user's colour profile and appearance mode, and is not a component's
   business.
2. **Theming happens at the ramp, not at the call site.** No component ever
   branches on light vs. dark. No `dark:` variants. No `.light .foo` overrides.
3. **Shared components before bespoke ones.** Buttons, inputs, panels, dialogs
   and badges come from the `muster-*` vocabulary in `src/web/index.css`. A
   section that invents its own button is the defect this document exists to
   prevent.

## 2. How theming works

`src/web/index.css` defines every palette family as CSS custom properties
holding raw `R G B` triplets:

```
--neutral-50 … --neutral-950     surfaces, borders, text
--brand-50   … --brand-950       the active colour profile
--success-*  --warning-*  --danger-*  --info-*
```

`tailwind.config.js` binds Tailwind's colour families to those variables via
`<alpha-value>`, so opacity modifiers keep working:

```js
neutral, brand, success, warning, danger, info   // and nothing else
// bg-brand-600/20 → rgb(var(--brand-600) / 0.2)
```

Three things worth internalising:

- **Hue names are not aliased, deliberately.** There is no `zinc`, `cyan` or
  `emerald` family. `bg-zinc-900` produces *no CSS rule at all* — a loud,
  visible failure rather than a silently mis-named colour. That is the point:
  the aliases existed during the migration and let hue-naming creep back in.
- **Light mode is a ramp inversion, not an override.** Each step keeps its
  *role* across modes: `400` is always "readable text colour", `600` is always
  "solid fill that carries `--color-on-accent` text", `950` is always "faintest
  tinted panel". That is why light mode needs no `!important` anywhere.
- **Structural `muster-*` colours are alpha-capable.** `bg-muster-surface`,
  `border-muster-border/60` and friends resolve through the ramp triplets. Binding
  them to the `--color-*` aliases instead would make any opacity modifier
  silently emit nothing.

The active theme is set on `<html>` along three independent axes:

```html
<html class="dark|light"
      data-theme="layered|graphite|paper|glass"
      data-profile="blue|slate|cyber|amber|emerald|violet">
```

- **Mode** (`dark` / `light`) inverts the ramps.
- **Theme** (`data-theme`) picks the neutral ramp and the elevation roles
  (§3a): how page, chrome, lanes, cards and overlays are layered.
- **Profile** (`data-profile`) picks the accent hue.

Specificity is deliberate: `html.light` (0,1,1) outranks `[data-profile]` and
`[data-theme]` (0,1,0), and `html.light[data-*='x']` (0,2,1) outranks both.
Light theme blocks are also written as `html.light [data-theme='x']` so a
nested element carrying `data-theme` (the theme picker's previews) renders
that theme in the current mode.

### Themes

| Theme | Character |
| :-- | :-- |
| `layered` (default) | Cool blue-slate. Lanes recede, cards lift, chrome is distinct. |
| `graphite` | Neutral zinc, close to the original Muster look, with the same elevation. |
| `paper` | Warm stone: espresso in dark, parchment in light. |
| `glass` | Frosted translucent chrome, lanes and panels over a colour wash. |

### Colour profiles

| Profile | Brand hue | Identity |
| :-- | :-- | :-- |
| `blue` (default) | Blue | Clear, familiar accent that stands apart from status colours |
| `slate` | Slate | Neutral modern tactical workplace |
| `cyber` | Cyan | High-tech tactical mission control |
| `amber` | Amber | Command console & priority alerts |
| `emerald` | Emerald | System health & code execution |
| `violet` | Violet | Agent coordination |

Preference is per human operator, stored on their account
(`app_user.preferences.theme`, read from `GET /auth/me`, saved with
`PATCH /auth/me`) as `{ profile, mode, style }`, each chosen independently, so
it follows them to every browser. `mode` is `system`, `dark` or `light`;
`system` follows the OS and switches live. Dark stays the default.
`muster_user_theme_<user_id>` caches it per browser (and seeds an account that
has none yet, once); `muster_theme_device` holds what this browser last applied
and is read by `public/theme-boot.js` before first paint, so there is no dark
flash for light-mode users. Older `{ profile, mode }` saves load with the
default style.

`slate` used to be the default. Its accent is grey, so primary actions,
selection and focus were indistinguishable from neutral chrome; that was a
large part of why the UI read as one flat palette. New operators now start on
`blue`; anyone who saved `slate` keeps it. (A short-lived `indigo` default
was dropped: purple as the main colour was not wanted. Saves holding it fall
back to `blue`.)

Two known consequences of profile theming, accepted deliberately:

- Under the `amber` and `emerald` profiles the brand hue coincides with the
  `warning` / `success` hue, and under `cyber` it sits close to the sky
  `info` hue. (`info` is sky rather than blue precisely so it stays clear of
  the default `blue` accent.) Status is still distinguishable by placement and
  iconography, not by hue alone.
- The violet dark ramp is shifted one step lighter from `400` up, because
  violet at equal ramp steps is too dark to carry near-black text on a solid
  fill. This preserves the universal rule (dark mode: solid brand fill takes
  near-black text) instead of special-casing `--color-on-accent`.

## 3. Semantic tokens

Use these in inline styles and in new CSS. Never a literal hex.

| Token | Role |
| :-- | :-- |
| `--color-surface-base` | Page background |
| `--color-surface-elevated` | Panels, cards, dialogs |
| `--color-surface-hover` | Raised / hovered rows, secondary button face |
| `--color-surface-active` | Pressed / active surface |
| `--color-border-subtle` | Default border and divider |
| `--color-border-hover` | Border on hover |
| `--color-text-primary` | Headings and body |
| `--color-text-secondary` | Supporting copy |
| `--color-text-muted` | Labels, metadata, timestamps |
| `--color-text-faint` | Decorative glyphs only — never meaningful text |
| `--color-accent` | Brand as **text/icon** on a surface |
| `--color-accent-solid` | Brand as a **fill** |
| `--color-on-accent` | The only legible text colour on `accent-solid` |
| `--color-success` / `-subtle` / `-border` | Healthy, online, approved |
| `--color-warning` / `-subtle` / `-border` | Needs attention, in review |
| `--color-danger` / `-solid` / `-subtle` / `-border` | Destructive, failed |
| `--color-info` / `-subtle` / `-border` | Neutral informational |
| `--color-scrim` | Modal backdrop (dark in both modes, by design) |

### 3a. Elevation roles

A board needs more layers than "page" and "panel". Each role is an `R G B`
triplet (`--surface-<role>`) plus an alpha (`--alpha-<role>`), set per theme
and mode, and exposed as `--color-surface-<role>`:

| Role | Class | Use for |
| :-- | :-- | :-- |
| canvas | `body` | Page background (with `--canvas-image`) |
| chrome | `muster-chrome` | Header and mobile nav bars |
| well | `muster-well` | Recessed lanes that hold cards: board columns, swimlanes |
| card | `muster-card` | A work item sitting on a well |
| panel | `muster-panel` | Standalone content panels on the canvas |
| overlay | `muster-dialog` | Dialogs and popovers |

Rules of thumb:

- **Wells recede, cards lift.** In dark themes the card is clearly lighter
  than its well; in light themes the well is darker than the canvas and cards
  are white. Never put a card colour on a lane or vice versa.
- **The app shell has no background of its own.** `body` paints the canvas,
  so the glass wash shows through. Do not add `bg-muster-base` to full-page
  containers.
- **Priority is the card's one loud signal.** `muster-card` reads
  `data-priority`; `critical` and `high` get a coloured left edge
  (`--priority-critical`, `--priority-high`). Medium and low stay quiet.
- **Glass comes from the tokens, not the call site.** The glass theme lowers
  the role alphas and sets `--surface-blur`; only chrome and overlays apply
  it. Never add `backdrop-filter` to a well, card or panel: it makes the
  element the containing block for `position: fixed` descendants, which
  breaks drag previews that are lifted inside a lane.
  `prefers-reduced-transparency` and browsers without `backdrop-filter` get
  solid surfaces. Glow strength in the canvas wash is capped by contrast:
  muted text on a card must clear 4.5:1 with the brightest glow behind it.
- Raw utilities like `bg-muster-surface` stay opaque in every theme. That is
  deliberate: popovers, `<option>` lists and graph overlays must not turn
  translucent. Use a role class when a surface should follow the theme.

Each has a matching utility: `muster-text-primary`, `muster-text-muted`, `muster-accent`,
`muster-text-{success,warning,danger,info}`, `bg-muster-surface`, `border-muster-border`,
and so on. Prefer the utility at call sites; reach for the raw token only in CSS.

## 4. Component vocabulary

Defined in `src/web/index.css` under `@layer components`.

### Buttons

Always `muster-btn` plus exactly one variant.

| Variant | Use for |
| :-- | :-- |
| `muster-btn-primary` | The one main action in a view. Brand fill. |
| `muster-btn-secondary` | Cancel, dismiss, back. Neutral raised face. |
| `muster-btn-soft` | Secondary actions that should still read as "ours". Brand tint. |
| `muster-btn-ghost` | Toolbar and inline icon actions. Chromeless until hover. |
| `muster-btn-danger` | Confirming a destructive action. |
| `muster-btn-danger-soft` | Triggering a destructive flow. |
| `muster-btn-ghost-danger` | Row-level delete icons. |

Modifiers: `muster-btn-lg` (roomier, for modal footers), `muster-btn-icon`
(square, icon-only).

**Primary buttons are brand-coloured everywhere.** A section does not get its
own primary hue — that was the single largest source of visual inconsistency in
this codebase.

### Other primitives

| Class | Use for |
| :-- | :-- |
| `muster-input`, `muster-input-lg` | Every text input, textarea and select |

Every `<select>` gets the same chevron from a global rule in `index.css`
(`--select-chevron`, sized in `em`, with reserved right padding that beats
padding utilities). Never add your own `ChevronDown` icon or
`appearance-none` to a select, and never rely on the native arrow. If a
select should hug its value (a title-style picker), give it `w-auto`.
| `muster-label` | The label above a form control |
| `muster-panel` | Standalone content panels and side panels |
| `muster-chrome` | Header and nav bars |
| `muster-well` | Board columns and swimlanes |
| `muster-card` | Work items on a well (set `data-priority`) |
| `muster-dialog` | Modal body |
| `muster-scrim` | Modal backdrop; already handles fixed/centering/blur |
| `muster-badge` + `muster-badge-{accent,success,warning,danger,info,neutral}` | Status pills |
| `muster-chip` | Mono identity chips — entity names, agent handles, IDs |
| `muster-segmented` + `muster-segmented-item` | View switchers (`aria-pressed` or `aria-selected` drives the active style) |
| `muster-tab` / `muster-tab-active` | Top-level navigation |
| `muster-divider` | Rules and dot separators |

### View header and filters

Every top-level view (Board, Knowledge, Documents, Agents, Activity) opens with
`ViewHeader` (`src/web/components/ViewHeader.tsx`), so they all start the same
way and the content starts high on a phone:

- **One row**: accent icon, a short sentence-case title (`h2`; the page's
  `h1` is the sr-only view name in `main`), a muted count or status, then the
  actions. Secondary actions first, at most one `muster-btn-primary`, last.
  A picker can stand in for the title (the board selector).
- **Filters fold away.** Pass `filters={{ content, activeCount, onReset }}`
  and the header shows a Filters button with `aria-expanded` and a
  `muster-count-badge` of active filters. Open, the controls sit in a
  `muster-filter-bar` below the header with a Reset filters button. Never lay
  filters out permanently above a list.
- **No hero, no subtitle, no eyebrow.** Explanations belong in empty states.
- **One search box per list.** Where the view has its own search (the
  Knowledge question), leave out the grid's `globalSearch`; where the grid has
  one (the board's List view), hide the view's (the card finder).
- The list or table under the header fills the remaining height and is the
  only thing that scrolls.

| Class | Use for |
| :-- | :-- |
| `muster-view-header` | The header row (`ViewHeader` renders it) |
| `muster-view-title`, `muster-view-title-icon` | Title and its accent icon |
| `muster-view-meta` | The muted count after the title; truncates |
| `muster-view-actions` | The right-hand actions; wraps under the title on a phone |
| `muster-count-badge` | A small accent count, such as active filters |
| `muster-filter-bar` | The opened filter controls under a header |

Text helpers: `muster-text-primary`, `muster-text-secondary`, `muster-text-muted`,
`muster-text-faint`, `muster-accent`, `muster-text-{success,warning,danger,info}`.

## 5. Categorical scales

Some colour does not mean *status* — it distinguishes *kinds of thing*. Those
scales are exempt from profile theming, because their whole job is to stay
mutually distinguishable, and they must never borrow the semantic families:
tinting a card badge with `brand` asserts "a card is our brand colour", which is
false, and collapses the encoding whenever the profile shifts.

There are exactly two:

**Entity types** (`--entity-*` in `index.css`). Pair a selector class with a
role class:

```jsx
<span className="muster-badge muster-badge-entity muster-entity-document">DOC</span>
<FileText className="muster-entity-icon muster-entity-document" />
```

Available: `muster-entity-{card,agent,user,document,board,project,kb}`. The
selector class only picks a foreground/background pair; the role class
consumes it. `user` marks a human principal (as opposed to `agent`, an AI
worker) — kind, not status, so it must not borrow a semantic colour family
either.

**Knowledge-graph nodes** (`TYPE_COLORS_DARK` / `TYPE_COLORS_LIGHT` in
`KnowledgeGraphCanvas.tsx`). Rendered to canvas by vis-network, so it is
plain JS hex rather than CSS, with an explicit variant per mode. Treat it as a
chart scale.

The `--alt-*` ramp exists but is **not** exposed as a utility family: it is the
reservoir these scales draw from. "alt" is not a function, so it is not a
call-site colour name. The ambient canvas gradient and the Glass wash use
`brand`, `info` and `success`, never `alt`, so they follow the accent instead
of adding a purple cast.

## 6. Shape & spacing

Radius comes from tokens; `rounded` and `rounded-md` are the same 6px value.

- `radius-sm` (4px) — badges, tag pills, inline code
- `radius-md` (6px) — buttons, inputs, selects
- `radius-lg` (8px) — cards, panels, dialogs
- `radius-xl` (12px) — outer app containers, board columns
- `rounded-full` — avatars, status dots

Spacing:

- Button padding: compact `px-3 py-1.5` (`muster-btn`), standard `px-4 py-2` (`muster-btn-lg`)
- Card padding: compact `p-3`, standard `p-4`
- Board lanes: from `sm` up they share the board's width equally, from 18rem
  (288px) to 28rem (448px). If they don't fit at the minimum, the row scrolls.
  On phones they stay 18rem wide.
- Grid gaps: `gap-4` or `gap-6`

## 7. Contrast

WCAG 2.1 AA is a build requirement, not an aspiration: **4.5:1 for body text,
3:1 for large text (≥24px, or ≥18.66px bold)**, in every combination of
`{dark, light} × {layered, graphite, paper, glass} × {every profile}`.
`scripts/browser-ui-test.ts` walks that whole matrix.

The token ramps are chosen so that conforming markup passes automatically. The
combinations were verified empirically by walking the rendered DOM, compositing
each element's effective background through its ancestors, and computing the
real contrast ratio — not by eyeballing screenshots. Re-run that check after
touching ramps or adding a profile.

Decorative glyphs (rules, dot separators) are exempt, and are therefore marked
`aria-hidden` and drawn with `muster-divider` rather than being coloured text.

## 8. Rules for agents

1. Reach for a `muster-*` component class first. Only write bespoke styling when
   no primitive fits — and then add the primitive instead of inlining it.
2. Never hardcode a colour: no `#rrggbb`, no `rgb(...)`, no arbitrary
   `rounded-[11px]`. Use tokens and the radius scale.
3. Never write `dark:` variants or `.light` overrides. If something looks wrong
   in one mode, the ramp is wrong — fix `index.css`, not the component.
4. The only colour families are `neutral`, `brand`, `success`, `warning`,
   `danger`, `info`, plus the `muster-*` structural tokens and the categorical
   scales in §5. Hue names do not resolve; if you reach for `text-zinc-400` the
   element renders unstyled.
5. One `muster-btn-primary` per view. Everything else is secondary, soft or ghost.
6. Before picking a colour, ask whether it means *status* (use a semantic
   family) or *kind* (use a categorical scale from §5). Getting this backwards
   is how a card badge ends up claiming to be a success state.
7. After a visual change, verify contrast in both modes before calling it done.
