let pressing = false;
const afterwards: (() => void)[] = [];

/**
 * Runs it now or, while a mouse button or a finger is down, right after its click: an error shown in between moves the
 * page, and the click lands beside the button it was meant for. (After a tap the browser sends mouse events of its own,
 * and only then does the field lose focus: those count as well.)
 */
export function afterPress(run: () => void): void {
  if (pressing) afterwards.push(run);
  else run();
}

// From the start: a press begins before the field loses focus.
if (typeof document !== 'undefined') {
  const down = (event: Event) => {
    if ((event as MouseEvent).button === 0) pressing = true;
  };
  const up = () => {
    if (!pressing) return;
    pressing = false;
    // The click follows in the same turn.
    setTimeout(() => {
      if (!pressing) for (const run of afterwards.splice(0)) run();
    });
  };
  for (const name of ['pointerdown', 'mousedown']) document.addEventListener(name, down, true);
  for (const name of ['pointerup', 'mouseup', 'pointercancel', 'dragend']) document.addEventListener(name, up, true);
}
