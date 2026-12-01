// Native UXP can ignore gap and escaped selectors such as .mb-1\.5.
// Register these rules in the native port's Tailwind v3 configuration.

function px(value) {
  if (typeof value !== "string") return null;
  if (value.endsWith("rem")) return `${parseFloat(value) * 16}px`;
  if (value.endsWith("px")) return value;
  return null;
}

function attr(name) {
  return `[class~="${name}"]`;
}

module.exports = function premiereTailwind({ addUtilities, theme }) {
  const spacing = theme("spacing") || {};
  const rules = {};
  const mark = (value) => `${value} !important`;
  for (const [key, raw] of Object.entries(spacing)) {
    const size = px(raw);
    if (!size) continue;
    if (String(key).includes(".")) {
      const box = (prefix, prop) => {
        rules[attr(`${prefix}-${key}`)] = { [prop]: mark(size) };
      };
      rules[attr(`m-${key}`)] = { margin: mark(size) };
      rules[attr(`mx-${key}`)] = { marginLeft: mark(size), marginRight: mark(size) };
      rules[attr(`my-${key}`)] = { marginTop: mark(size), marginBottom: mark(size) };
      box("mt", "marginTop");
      box("mr", "marginRight");
      box("mb", "marginBottom");
      box("ml", "marginLeft");
      rules[attr(`p-${key}`)] = { padding: mark(size) };
      rules[attr(`px-${key}`)] = { paddingLeft: mark(size), paddingRight: mark(size) };
      rules[attr(`py-${key}`)] = { paddingTop: mark(size), paddingBottom: mark(size) };
      box("pt", "paddingTop");
      box("pr", "paddingRight");
      box("pb", "paddingBottom");
      box("pl", "paddingLeft");
    }
    const gap = attr(`gap-${key}`);
    // Use the same single margin fallback in the browser comparison. A real
    // gap plus the synthetic margin would double the spacing there.
    rules[`[class~="flex"]${gap}, [class~="inline-flex"]${gap}`] = { gap: mark("0") };
    rules[`[class~="flex"]${gap} > * + *, [class~="inline-flex"]${gap} > * + *`] = { marginLeft: mark(size) };
    rules[`[class~="flex-col"]${gap} > * + *`] = { marginLeft: mark("0"), marginTop: mark(size) };
    rules[`[class~="flex-row-reverse"]${gap} > * + *`] = { marginLeft: mark("0"), marginRight: mark(size) };
    rules[`[class~="flex-col-reverse"]${gap} > * + *`] = { marginLeft: mark("0"), marginBottom: mark(size) };
    rules[`[class~="flex-wrap"]${gap} > *`] = { marginRight: mark(size), marginBottom: mark(size) };
    rules[`[class~="flex-wrap"]${gap} > * + *`] = { marginLeft: mark("0"), marginTop: mark("0") };
    rules[`${attr(`space-y-${key}`)} > * + *`] = { marginTop: mark(size) };
    rules[`${attr(`space-x-${key}`)} > * + *`] = { marginLeft: mark(size) };
  }

  const dimensions = {
    w: "width",
    h: "height",
    "min-w": "minWidth",
    "min-h": "minHeight",
    "max-w": "maxWidth",
    "max-h": "maxHeight"
  };
  for (const [utility, property] of Object.entries(dimensions)) {
    for (const [key, raw] of Object.entries(theme(property) || {})) {
      if (!key.includes(".")) continue;
      const size = px(raw);
      if (size) rules[attr(`${utility}-${key}`)] = { [property]: mark(size) };
    }
  }
  addUtilities(rules);
};
