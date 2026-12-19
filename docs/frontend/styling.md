# Styling with Tailwind

How to colour and style components with Tailwind and the project's theme. The theme lives in
`frontend/packages/ui/src/styles/global.css`, shared by every app.

## The theme in two layers

**The palette** is the game's raw colours: `pine`, a green ramp, and `bone`, a sand ramp. Numbers
run from light (50) to dark (950), as in Tailwind's own colours. Nothing else in the theme is a
brand colour.

**Semantic tokens** name what a colour is for, such as `card`, `primary` or `surface-brand`. The
light theme (`:root`) and the dark theme (`:root.dark`) each give every token a palette colour.
Components use the tokens, so they follow the theme without any `dark:` classes:

```tsx
// Good: one class, right in both themes
<div className="bg-card text-card-foreground">

// Bad: a palette colour picks one look for both themes
<div className="bg-bone-100 text-pine-700">

// Bad: the theme already does this
<div className="bg-card dark:bg-pine-850">
```

Reach for a palette colour (`bg-pine-500`) only when something must look the same in both themes,
and for a `dark:` class only when a token can't express the difference. If several places need the
same exception, add a token instead.

## The identity in both themes

Light mode is a sage page (`pine-200`), sand cards (`bone-100`) and deep pine text (`pine-700`).

Dark mode is the same place at night. Surfaces come from the dark end of the pine ramp (`pine-950`
page, `pine-850` cards), body text from the bone ramp (`bone-100`, a sand cream), and green titles
and icons from the light end of the pine ramp (`pine-200`, the light-mode page sage).
**Dark mode uses no neutral greys.** An earlier dark theme used plain greys and white, and it lost
the game's look: it read as a generic dark template with a green accent. Keep new dark values
inside the two ramps.

**Keep the dark steps far apart in lightness.** Dark mode orders its colours from dark to light:
page, card, `surface-brand`, button (`primary`), text. If neighbouring steps are close in
lightness, the page looks flat even though it is green. A quick test is to view a screenshot in
greyscale: the page, cards, green panels and buttons should each be clearly distinct.

## Which token to use

Two token sets exist side by side. The shadcn set (`background`, `card`, `primary`, …) is the one
most code uses, and the shared components in `@energetica/ui` are built on it. The newer set
(`surface-*`, `fg-*`, `border-*`) adds names the shadcn set lacks. Use whichever has the
name you need; don't add a third name for a colour that already has one.

| Use                                       | Token                                                | Tailwind classes                             |
| ----------------------------------------- | ---------------------------------------------------- | -------------------------------------------- |
| Page background                           | `background`                                         | `bg-background`                              |
| Body text                                 | `foreground`                                         | `text-foreground`                            |
| Cards and panels                          | `card`, `card-foreground`                            | `bg-card text-card-foreground`               |
| Popovers, menus                           | `popover`, `popover-foreground`                      | `bg-popover`                                 |
| Quieter fills and secondary text          | `muted`, `muted-foreground`                          | `bg-muted text-muted-foreground`             |
| Buttons, badges, other actions            | `primary`, `primary-foreground`                      | `bg-primary text-primary-foreground`         |
| Green text and icons, such as titles      | `fg-brand`                                           | `text-fg-brand`                              |
| A large brand-green block, such as a hero | `surface-brand`, `fg-on-brand`                       | `bg-surface-brand text-fg-on-brand`          |
| Default borders                           | `border`                                             | `border-border` (applied to every element)   |
| Dividers                                  | `border-subtle`                                      | `border-border-subtle`                       |
| Inset areas, table rows                   | `surface-sunken`                                     | `bg-surface-sunken`                          |
| Links                                     | `hyperlink`                                          | `text-hyperlink`                             |
| Errors, deleting                          | `destructive`                                        | `bg-destructive text-destructive-foreground` |
| Status                                    | `info`, `warning`, `success` and their `-foreground` | `bg-info text-info-foreground`               |

### Three greens: `primary`, `surface-brand` and `fg-brand`

In light mode all three are `pine-700`. In dark mode they differ, because each has a different job
on a dark background:

- `primary` is for actions: buttons, badges, the slider. In dark mode it is a strong, light green
  (`pine-400`) with dark text, so buttons stand out.
- `surface-brand` is for large blocks of green, such as the landing page's hero and its "call to
  action" panels. In dark mode it is `pine-600`, lighter than the cards but darker than the
  buttons, so a big block stands out without outshining them. Don't fill a large area with
  `bg-primary`.
- `fg-brand` is for green text and icons. In dark mode it is the light sage `pine-200`, which reads
  well as text. Don't use `text-primary` for green text: the button green is too strong for it.

### Adding a token

1. Add the value to both `:root` and `:root.dark` in `global.css`. For a surface, text, border or
   brand colour, use a palette colour. Status, chart and asset colours may have their own values.
2. Bridge it to Tailwind in the `@theme inline` block: `--color-<name>: var(--<name>);`.
3. Add a swatch to the design page (`apps/freeplay/src/routes/app/internal/design.tsx`).

If no palette step fits, add a step to the ramp rather than writing a raw colour into a theme.

## Light and dark mode

The apps follow the system's light or dark setting; there is no theme toggle. The `dark` class on
the document carries the theme. An inline script sets it before the page is first drawn
(`systemTheme` in `frontend/vite.shared.ts`), and `ThemeProvider` keeps it in step with the system.
A page that must always be dark, such as the Workshop control room, calls `useForcedDark()`.

Code that reads a colour in JavaScript, such as a chart, reads the token with `resolveCSSVar`
(`@energetica/ui/lib/color-utils`). It must read it again when the theme changes: make the colours
depend on `resolvedTheme` from `useTheme()`, as `packages/charts/src/components/time-series-chart.tsx`
does.

## Text colour is inherited

`body` sets the text colour (`text-foreground`, in `global.css`). Pages and components inherit it,
and set a text colour only when they differ from it:

```tsx
// Good: inherits the text colour
function Dashboard() {
  return <div className="p-4 md:p-8">{/* content */}</div>;
}

// Bad: repeats what body already sets
function Dashboard() {
  return <div className="p-4 md:p-8 text-foreground">{/* content */}</div>;
}
```

## Conditional Classes with clsx

```ts
import { cn } from "@energetica/ui/lib/utils";

<button
    className={cn(
        "px-4 py-2 rounded",
        isActive && "bg-primary text-primary-foreground",
        isDisabled && "opacity-50 cursor-not-allowed"
    )}
>
```

## Responsive Design

Use mobile-first approach:

```ts
<div className="
    grid grid-cols-1           // Mobile
    md:grid-cols-2             // Tablet
    lg:grid-cols-4             // Desktop
">
```

## Icons

### Use lucide-react

```ts
import { Home, Settings, User } from "lucide-react";

<Home className="w-5 h-5" />
<Settings className="w-5 h-5 text-fg-brand" />
```

**Advantages:**

- Tree-shakeable (only bundle icons you use)
- Consistent sizing
- Themeable with Tailwind classes
- TypeScript support

**Avoid:**

- Emojis (inconsistent across platforms)
- Font Awesome (requires loading entire font)

## Asset Colors

For facility and resource colors, use the CSS variable system defined in `global.css`:

```ts
const colorVar = `--asset-color-${facility.toLowerCase().replace(/_/g, "-")}`;

<div
    className="h-full transition-all"
    style={{
        width: `${usage * 100}%`,
        backgroundColor: `var(${colorVar})`,
    }}
/>;
```

See [asset-colours.md](asset-colours.md) for complete documentation.

## Layout Utilities

### Spacing

```ts
// Consistent spacing scale
"p-4"; // 1rem padding
"p-6"; // 1.5rem padding
"p-8"; // 2rem padding

// Responsive padding
"p-4 md:p-6 lg:p-8";
```

### Flexbox

```ts
// Common flex patterns
"flex items-center justify-between"; // Navbar
"flex flex-col gap-4"; // Vertical stack
"flex flex-wrap gap-2"; // Tag list
```

### Grid

```ts
// Responsive grid
"grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4";

// Auto-fit grid
"grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-4";
```

## Performance Tips

### Avoid Dynamic Classes

```ts
// ❌ BAD - Tailwind can't detect dynamic classes
<div className={`bg-${color}-500`}>

// ✅ GOOD - Use inline styles for dynamic values
<div style={{ backgroundColor: `var(--asset-color-${color})` }}>

// ✅ BETTER - Use cn() with conditional logic
<div className={cn(
    color === 'green' && 'bg-green-500',
    color === 'red' && 'bg-red-500',
)}>
```

### Purge Unused Styles

Tailwind automatically purges unused styles in production. Keep class names static for best results.

## Common Mistakes

### 1. Hard-coding colours

```tsx
// ❌ BAD: fixed colours, wrong in one of the themes
className = "text-black bg-white";

// ✅ GOOD
className = "text-foreground bg-card";
```

### 2. Writing dark mode by hand

```tsx
// ❌ BAD: a second colour system next to the theme
className = "bg-white dark:bg-gray-800 text-black dark:text-white";

// ✅ GOOD: the token already changes with the theme
className = "bg-card text-card-foreground";
```

### 3. Overusing `transition-all`

```ts
// ❌ BAD - Animates everything
className = "transition-all";

// ✅ GOOD - Specific transitions
className = "transition-colors duration-150";
```

See [animations.md](animations.md) for animation best practices.

## Checklist

Before committing styled components:

- [ ] Colours come from semantic tokens, not palette colours or hex values
- [ ] No `dark:` classes that a token could replace
- [ ] No neutral greys in dark mode
- [ ] Follows mobile-first responsive design
- [ ] Uses lucide-react for icons
- [ ] Proper contrast ratios for accessibility

## See Also

- [animations.md](animations.md) - Animation and transition guidelines
- [asset-colours.md](asset-colours.md) - Asset-specific color system
- [best-practices.md](best-practices.md) - General React patterns
