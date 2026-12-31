import {describe, expect, it, vi} from 'vitest';

import {Button, IconButton} from '../src/portal/ui';

/** The second click of a double click lands before "Saving…" is on the screen: it must not send the form again. */
describe('a double click', () => {
  const click = (element: {props: {onClick?: (event: never) => void}}, detail: number) => {
    const event = {detail, preventDefault: vi.fn()};
    element.props.onClick?.(event as never);
    return event.preventDefault.mock.calls.length > 0;
  };

  it('submits a form once', () => {
    const submit = Button({type: 'submit', children: 'Save'});
    expect(click(submit, 1)).toBe(false);
    expect(click(submit, 2)).toBe(true);
    // Enter in a field, and a screen reader's press, come without a count.
    expect(click(submit, 0)).toBe(false);
  });

  it('runs an action that shows it is busy once', () => {
    const onClick = vi.fn();
    for (const element of [Button({pending: false, onClick, children: 'Block'}), IconButton({icon: 'trash', label: 'Remove', pending: false, onClick})]) {
      onClick.mockClear();
      click(element, 1);
      click(element, 2);
      expect(onClick).toHaveBeenCalledTimes(1);
    }
  });

  it('still counts where every press matters, like the next month', () => {
    const onClick = vi.fn();
    const next = IconButton({icon: 'chevron-right', label: 'Next month', onClick});
    click(next, 1);
    click(next, 2);
    expect(onClick).toHaveBeenCalledTimes(2);
  });
});
