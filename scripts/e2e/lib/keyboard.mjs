/**
 * Keyboard-only assertions for the browser journeys.
 *
 * The unit under test is what a keyboard user actually experiences: which
 * element `Tab` reaches, whether that element paints a focus indicator, and
 * where focus lands after the page changes a step underneath them. Every
 * helper therefore reads `document.activeElement` in the page and compares the
 * *computed* style before and after blurring — `:focus-visible` matching is a
 * heuristic, not proof that anything is drawn (PLAN.md §9.9 journey 8).
 */

const readable = (value) =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);

/** Describes the active element in a form a failure message can name. */
export function describeFocus(info) {
  if (!info || info.body || info.tag === "BODY") return "<body>";
  const parts = [info.tag.toLowerCase()];
  if (info.id) parts.push(`#${info.id}`);
  if (info.name) parts.push(`[name=${info.name}]`);
  if (info.type) parts.push(`[type=${info.type}]`);
  const label = info.text ? ` "${info.text}"` : "";
  return `${parts.join("")}${label}`;
}

/**
 * Reads the active element, whether it matches `selector`, and the paint state
 * a focus indicator would have to change. One round trip per key press.
 */
export async function activeInfo(page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body || el === document.documentElement) {
      return { body: true, tag: el ? el.tagName : "none" };
    }

    const read = () => {
      const cs = getComputedStyle(el);
      return {
        outline: `${cs.outlineStyle}|${cs.outlineWidth}|${cs.outlineColor}`,
        shadow: cs.boxShadow,
      };
    };

    const focused = read();
    return {
      body: false,
      tag: el.tagName,
      id: el.id,
      name: el.getAttribute("name") ?? "",
      type: el.getAttribute("type") ?? "",
      role: el.getAttribute("role") ?? "",
      text: readableText(el),
      focused,
    };

    function readableText(node) {
      const label = node.getAttribute("aria-label");
      const text = label || node.textContent || "";
      return String(text).replace(/\s+/g, " ").trim().slice(0, 60);
    }
  });
}

/**
 * Compares the focused element's computed paint with its own unfocused paint.
 * Returns the report so the caller can build an actionable message.
 */
export async function focusRingReport(page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body || el === document.documentElement) {
      return { found: false };
    }

    const read = () => {
      const cs = getComputedStyle(el);
      return {
        outline: `${cs.outlineStyle} ${cs.outlineWidth} ${cs.outlineColor}`,
        shadow: cs.boxShadow,
      };
    };
    const drawsSomething = (state) => {
      const style = state.outline.split(" ")[0];
      const width = parseFloat(state.outline.split(" ")[1]);
      return (style !== "none" && width > 0) || state.shadow !== "none";
    };

    const focused = read();
    el.blur();
    const blurred = read();
    el.focus();
    const refocused = read();

    return {
      found: true,
      focused,
      blurred,
      refocused,
      draws: drawsSomething(focused),
      drawsBlurred: drawsSomething(blurred),
      same: focused.outline === blurred.outline && focused.shadow === blurred.shadow,
    };
  });
}

/**
 * Asserts the element keyboard focus just landed on paints a visible
 * indicator. `context` names the step and the control, so a failure reads
 * "checkout address: checkout-province shows no focus indicator…" instead of
 * "focus assertion failed".
 */
export async function assertVisibleRing(page, context) {
  const report = await focusRingReport(page);
  if (!report.found) {
    throw new Error(
      `${context}: focus is on <body> after the key press — nothing received focus`,
    );
  }
  if (!report.draws) {
    throw new Error(
      `${context}: no visible focus indicator (outline ${report.focused.outline}, box-shadow ${report.focused.shadow})`,
    );
  }
  if (report.same) {
    throw new Error(
      `${context}: the focused and unfocused states paint identically (outline ${report.focused.outline}, box-shadow ${report.focused.shadow}) — the indicator is not caused by focus`,
    );
  }
}

/**
 * Presses Tab (or Shift+Tab) until focus matches `selector`.
 *
 * Every stop on the way is checked for a focus ring, because "the control was
 * reachable" says nothing about whether the user could see where they were.
 * `label` names the destination in the failure message.
 */
export async function tabUntil(
  page,
  selector,
  { max = 200, back = false, ring = true, label } = {},
) {
  const key = back ? "Shift+Tab" : "Tab";
  const direction = back ? "Shift+Tab" : "Tab";
  let last = null;

  for (let press = 1; press <= max; press++) {
    await page.keyboard.press(key);
    const info = await page.evaluate((sel) => {
      const el = document.activeElement;
      if (!el || el === document.body || el === document.documentElement) {
        return { body: true, tag: el ? el.tagName : "none", matches: false };
      }
      const label = el.getAttribute("aria-label") ?? "";
      return {
        body: false,
        matches: el.matches(sel),
        tag: el.tagName,
        id: el.id,
        name: el.getAttribute("name") ?? "",
        type: el.getAttribute("type") ?? "",
        text: String(label || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60),
      };
    }, selector);

    last = info;

    if (info.matches) {
      if (ring) {
        await assertVisibleRing(
          page,
          `${label ?? selector} (stop ${press} from the start)`,
        );
      }
      return { ...info, presses: press, direction };
    }
  }

  throw new Error(
    `${label ?? selector}: focus never arrived after ${max} ${direction} presses; it stopped on ${describeFocus(last)}`,
  );
}

/** Asserts focus is on `selector`, naming what it is on instead. */
export async function assertFocusOn(page, selector, context) {
  const info = await page.evaluate((sel) => {
    const el = document.activeElement;
    if (!el || el === document.body) return { body: true, tag: el ? el.tagName : "none" };
    return {
      body: false,
      matches: el.matches(sel),
      tag: el.tagName,
      id: el.id,
      name: el.getAttribute("name") ?? "",
      type: el.getAttribute("type") ?? "",
      text: String(el.getAttribute("aria-label") || el.textContent || "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 60),
    };
  }, selector);

  if (!info.matches) {
    throw new Error(`${context}: expected ${selector}, focus is on ${describeFocus(info)}`);
  }
  return info;
}

/**
 * Types into the focused control the way a person does. Playwright's
 * `keyboard.type` dispatches real key events, so a controlled React input and
 * a cross-origin Stripe field both receive them — `fill()` on a Stripe iframe
 * would bypass the keyboard path this journey exists to prove.
 */
export async function typeFocused(page, value, delay = 8) {
  await page.keyboard.type(value, { delay });
}

/**
 * Reads the text that labels a section through `aria-labelledby`, i.e. what a
 * screen reader announces when the section takes focus.
 */
export async function sectionLabel(page, selector) {
  return page.evaluate((sel) => {
    const section = document.querySelector(sel);
    if (!section) return null;
    const ids = (section.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean);
    const text = ids
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    return { id: section.id, labelled: text || null };
  }, selector);
}

/**
 * The element that actually holds focus, descending through nested iframes.
 *
 * Stripe's Payment Element mounts its fields two frames deep, so the parent
 * document's `activeElement` is only ever the outer `<iframe>`; a check written
 * against it can neither say which card field the user is in nor prove that
 * the fields are reachable at all.
 */
export async function deepestFocus(page) {
  let frame = page.mainFrame();
  const trail = [];

  for (let depth = 0; depth < 8; depth++) {
    const info = await frame
      .evaluate(() => {
        const el = document.activeElement;
        if (!el) return null;
        return {
          tag: el.tagName,
          id: el.id,
          name: el.getAttribute("name") ?? "",
          type: el.getAttribute("type") ?? "",
          text: String(el.getAttribute("aria-label") || el.textContent || "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 60),
          frameName: el.tagName === "IFRAME" ? el.getAttribute("name") : null,
        };
      })
      .catch(() => null);

    if (!info) return { frame, trail, body: true, tag: "none", name: "" };
    trail.push(`${info.tag}${info.name ? `[name=${info.name}]` : ""}`);

    if (!info.frameName) return { frame, trail, ...info, body: false };

    const child = frame.childFrames().find((f) => f.name() === info.frameName);
    if (!child) return { frame, trail, ...info, body: false, missingChild: true };
    frame = child;
  }

  return { frame, trail, tag: "iframe-nesting-too-deep", body: false, name: "" };
}

