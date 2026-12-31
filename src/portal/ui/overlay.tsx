import {type QueryClient, useQueryClient} from '@tanstack/react-query';
import {useBlocker} from '@tanstack/react-router';
import {
  createContext,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {createPortal} from 'react-dom';

import {Button, IconButton} from './button';
import {Notice} from './display';
import {Icon, type IconName} from './icon';

/**
 * Dialogs, drawers, confirmations, toasts and menus. Dialogs are the native
 * `<dialog>` (`showModal()`): focus is trapped and returned, Esc closes, the
 * page behind is inert. Never `window.alert` / `window.confirm` in the portal:
 * use `useConfirm()` and `useToast()` (both mounted once by the shell).
 */

// ---------------------------------------------------------------- dialog --

/** Closes it and gives the keyboard back to what opened it. The browser does so itself, but not while another dialog (a question) still lies over the page. */
function closeDialog(dialog: HTMLDialogElement, opener: Element | null) {
  takeLayer(dialog);
  dialog.close();
  setTimeout(() => {
    if (document.activeElement === document.body && opener instanceof HTMLElement && opener.isConnected) opener.focus({preventScroll: true});
  });
}

/** The first thing to fill in: its own when it can be used, `null` while it isn't there (or not yet: a list still loading). */
function firstField(body: Element): HTMLElement | null {
  for (const node of body.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input:not([type=hidden], [type=file], [readonly]), select, textarea')) {
    if (node.closest('fieldset:disabled, details:not([open])') || !node.getClientRects().length) continue;
    if (node.disabled) return null;
    // A choice starts on what is chosen.
    return (node.type === 'radio' && body.querySelector<HTMLElement>(`input[name="${CSS.escape(node.name)}"]:checked`)) || node;
  }
  return null;
}

/** The open ones, the front one last: Esc is for that one. */
const layers: HTMLDialogElement[] = [];
const showDialog = (dialog: HTMLDialogElement) => {
  dialog.showModal();
  layers.push(dialog);
};
const takeLayer = (dialog: HTMLDialogElement) => {
  const at = layers.lastIndexOf(dialog);
  if (at >= 0) layers.splice(at, 1);
};

/** `toField`: it starts in its first field, also one that comes once its content has loaded. */
function useDialog(open: boolean, onClose: () => void, dismissible: boolean, toField = false) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  // Taken off the page while open (`{editing && <Drawer open …>}`): closed first, while it is still there.
  useLayoutEffect(() => {
    const dialog = ref.current;
    return () => {
      if (!dialog) return;
      takeLayer(dialog);
      if (dialog.open) closeDialog(dialog, opener.current);
    };
  }, []);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      opener.current = document.activeElement;
      showDialog(dialog);
      // The browser lands on the Close button. A dialog that starts with a field starts there: what is typed
      // at once goes in it, and a space no longer closes the dialog.
      const first = document.activeElement?.closest('.modal-head, .drawer-head') && dialog.querySelector<HTMLElement>('.modal-body, .drawer-body')?.querySelector<HTMLElement>('a[href], button, input, select, textarea');
      if (first && first.matches('input:not([type=checkbox], [type=radio], [type=file], [type=date], [type=time], :disabled), textarea:not(:disabled)')) first.focus();
    }
    if (!open) takeLayer(dialog);
    if (!open && dialog.open) closeDialog(dialog, opener.current);
    const body = open && toField && dialog.querySelector('.drawer-body');
    if (!body) return;
    // Only until somebody is anywhere else than where the browser put them.
    const waiting = () => document.activeElement === dialog || Boolean(document.activeElement?.closest('.drawer-head') && dialog.contains(document.activeElement));
    const start = () => {
      if (!waiting()) return true;
      const field = firstField(body);
      field?.focus();
      return Boolean(field);
    };
    if (start()) return;
    const watch = new MutationObserver(() => start() && watch.disconnect());
    watch.observe(body, {childList: true, subtree: true, attributes: true, attributeFilter: ['disabled']});
    return () => watch.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    // Esc, before the browser acts on it: it lets a dialog refuse only once until the next press or click, then closes it by itself.
    const key = (event: KeyboardEvent) => {
      // A menu or a hint inside took it, or it ends a word being composed.
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || layers.at(-1) !== dialog) return;
      event.preventDefault();
      if (dismissible && !event.repeat) onClose();
    };
    // Closed by the browser all the same: back at once, with what was typed, and then as any other way out.
    const closed = () => {
      if (!open || dialog.open || !dialog.isConnected) return;
      takeLayer(dialog);
      showDialog(dialog);
      if (dismissible) onClose();
    };
    // Any other way the browser has to close it (Back on a phone).
    const cancel = (event: Event) => {
      // A file picker inside, closed without a file, says "cancel" too, and it bubbles.
      if (event.target !== dialog) return;
      event.preventDefault();
      if (dismissible) onClose();
    };
    document.addEventListener('keydown', key);
    dialog.addEventListener('close', closed);
    dialog.addEventListener('cancel', cancel);
    return () => {
      document.removeEventListener('keydown', key);
      dialog.removeEventListener('close', closed);
      dialog.removeEventListener('cancel', cancel);
    };
  }, [open, onClose, dismissible]);
  // Where the press began: text selected in a field and let go outside is no click on the backdrop.
  const pressed = useRef(false);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const down = (event: PointerEvent) => {
      pressed.current = event.target === dialog;
    };
    dialog.addEventListener('pointerdown', down);
    return () => dialog.removeEventListener('pointerdown', down);
  }, []);
  // A click on the backdrop (the dialog box itself, outside its content) closes it.
  const onClick = (event: React.MouseEvent<HTMLDialogElement>) => {
    if (dismissible && pressed.current && event.target === event.currentTarget) onClose();
  };
  return {ref, onClick};
}

type DialogProps = {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** The buttons at the bottom: the primary action LAST (right). */
  footer?: ReactNode;
  /** False while an action runs: Esc, the backdrop and × do nothing. */
  dismissible?: boolean;
  size?: 'sm' | 'md' | 'lg';
};

/**
 * A centred dialog for a short task or a question (invite someone, rename,
 * confirm). Long forms and record details belong in a `Drawer`.
 */
export function Modal({open, onClose, title, description, children, footer, dismissible = true, size = 'md'}: DialogProps) {
  const {ref, onClick} = useDialog(open, onClose, dismissible);
  const id = useId();
  return (
    <dialog ref={ref} className={`modal modal-${size}`} aria-labelledby={`${id}-title`} onClick={onClick}>
      {open && (
        <div className="modal-box">
          <div className="modal-head">
            <div>
              <h2 id={`${id}-title`}>{title}</h2>
              {description && <p>{description}</p>}
            </div>
            <IconButton icon="x" label="Close" size="sm" onClick={onClose} disabled={!dismissible} />
          </div>
          {children && <div className="modal-body">{children}</div>}
          {footer && <div className="modal-foot">{footer}</div>}
        </div>
      )}
    </dialog>
  );
}

// ------------------------------------------------------- unsaved changes --

const LEAVE: ConfirmOptions = {title: 'Leave without saving?', body: 'What you changed here is lost.', confirmLabel: 'Don’t save', cancelLabel: 'Keep editing'};
let leftAt = 0;

/** Asked once a way out: of two parts with changes, the second takes the answer of the first. */
async function askToLeave(confirm: (options: ConfirmOptions) => Promise<boolean>): Promise<boolean> {
  if (Date.now() - leftAt < 300) return true;
  const ok = await confirm(LEAVE);
  if (ok) leftAt = Date.now();
  return ok;
}

/** Something is being saved, or was a moment ago: a form that closes with that may still be on the page. */
const justSaved = (client: QueryClient) =>
  client.getMutationCache().getAll().some(({state}) => state.status === 'pending' || (state.status === 'success' && Date.now() - state.submittedAt < 10_000));

/** Back, a link or a reload while `unsaved`: asked first. `onLeave`: what else goes when they do leave. `ask`: a question of its own. */
export function useLeaveGuard(unsaved: boolean, onLeave?: () => void, ask?: () => Promise<boolean>) {
  const confirm = useConfirm();
  const client = useQueryClient();
  const now = useRef({unsaved, onLeave});
  useLayoutEffect(() => {
    now.current = {unsaved, onLeave};
    return () => {
      now.current = {unsaved: false, onLeave: undefined};
    };
  });
  useBlocker({
    shouldBlockFn: async () => {
      // A save that closes the form and moves on in the same breath: no question once the form is gone, which takes a moment to draw.
      const until = Date.now() + (justSaved(client) ? 600 : 0);
      do await new Promise(resolve => setTimeout(resolve, 15));
      while (now.current.unsaved && Date.now() < until);
      if (!now.current.unsaved) return false;
      if (!(await (ask ? ask() : askToLeave(confirm)))) return true;
      now.current.onLeave?.();
      return false;
    },
    enableBeforeUnload: unsaved,
    disabled: !unsaved,
  });
}

/** What stands in the form's fields, switches and rows, to tell whether a press on a button changed any of it. */
function contentOf(dialog: HTMLElement): string {
  const out: string[] = [];
  for (const node of dialog.querySelectorAll('.drawer-body :is(input:not([type=search], [type=file], [readonly]), select, textarea, [role=switch], [role=radio], [aria-pressed=true], [aria-label^="Remove"], [aria-label^="Take"])')) {
    if (node.closest('dialog') !== dialog || node.matches('[data-view-only]')) continue;
    if (node instanceof HTMLInputElement && (node.type === 'checkbox' || node.type === 'radio')) out.push(String(node.checked));
    else if (node instanceof HTMLInputElement || node instanceof HTMLSelectElement || node instanceof HTMLTextAreaElement) out.push(node.value);
    else out.push(node.getAttribute('aria-checked') ?? node.getAttribute('aria-label') ?? node.textContent ?? '');
  }
  return JSON.stringify(out);
}

/** The first thing marked wrong comes into view and gets the focus; false = nothing is. A group's error: its first choice. */
function focusWrong(dialog: HTMLElement): boolean {
  const wrong = dialog.querySelector<HTMLElement>('.drawer-body :is([aria-invalid="true"], .editor-error, .field-error[role="alert"])');
  if (!wrong) {
    // Refused as a whole: why stands at the end of a form that can be long.
    const why = dialog.querySelector<HTMLElement>('.drawer-body .notice-danger[role="alert"]');
    if (why) {
      // The Save button was off while it saved, which drops the focus.
      if (!dialog.contains(document.activeElement) || document.activeElement === dialog) {
        why.tabIndex = -1;
        why.focus({preventScroll: true});
      }
      why.scrollIntoView({block: 'nearest'});
    }
    return Boolean(why);
  }
  // The screen saw to it itself.
  if (document.activeElement?.matches('[aria-invalid="true"], .editor-error') && dialog.contains(document.activeElement)) return true;
  const field = wrong.matches('[aria-invalid], [tabindex]') ? wrong : wrong.closest('fieldset, [role="group"], .field')?.querySelector<HTMLElement>('input:not(:disabled), select:not(:disabled), textarea:not(:disabled), button:not(:disabled)');
  if (!field) wrong.tabIndex = -1;
  (field ?? wrong).focus({preventScroll: true});
  wrong.scrollIntoView({block: 'center'});
  return true;
}

/**
 * A panel that slides in from the right: a create / edit form, a record's
 * details, a filter panel. Put the form's `<form>` around the WHOLE drawer
 * content (pass it as `as="form"` props) so the footer's submit button works.
 */
export function Drawer({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  dismissible = true,
  onSubmit,
  ownCloseCheck = false,
  unsaved,
  startInField = Boolean(onSubmit),
}: DialogProps & {
  onSubmit?: (event: React.FormEvent<HTMLFormElement>) => void;
  /** The screen asks about unsaved changes itself, however they leave. */
  ownCloseCheck?: boolean;
  /** Whether leaving loses something. Left out: once something in the form was changed (a field with `data-view-only` only picks what is shown). False where nothing can be lost: a result shown after saving, a form that only looks things up. */
  unsaved?: boolean;
  /** The focus starts in the first field. A form does. */
  startInField?: boolean;
}) {
  // A form somebody changed doesn't go by a slip (Esc, the ×, a click beside it, Back, a reload) without a question.
  const confirm = useConfirm();
  const [touched, setTouched] = useState(false);
  // Also when a saved form starts over ("Invite someone else").
  useEffect(() => {
    if (!open || unsaved === false) setTouched(false);
  }, [open, unsaved]);
  const asks = open && Boolean(onSubmit) && !ownCloseCheck && (unsaved ?? touched);
  useLeaveGuard(asks, onClose);
  const dismiss = () => {
    if (!asks) return onClose();
    void askToLeave(confirm).then(ok => ok && onClose());
  };
  const {ref, onClick} = useDialog(open, dismiss, dismissible, startInField);
  // What a button changed (a row added, taken out or moved), not what it only opened.
  const pressed = (event: React.MouseEvent) => {
    const dialog = ref.current;
    const button = (event.target as Element).closest('button');
    if (touched || !dialog || !button || button.type === 'submit' || button.closest('dialog') !== dialog || button.closest('.drawer-head, .drawer-foot') || button.matches('[aria-haspopup], [aria-expanded], [role=tab]')) return;
    const before = contentOf(dialog);
    setTimeout(() => dialog.open && contentOf(dialog) !== before && setTouched(true));
  };
  // A save refused, here or by the server: to what is wrong, unless they are busy elsewhere by then.
  const checking = useRef(false);
  const check = () => {
    if (checking.current && dismissible && ref.current?.open && focusWrong(ref.current)) checking.current = false;
  };
  useEffect(check);
  const moved = () => {
    checking.current = false;
  };
  const id = useId();
  const content = (
    <>
      <div className="drawer-head">
        <div>
          <h2 id={`${id}-title`}>{title}</h2>
          {description && <p>{description}</p>}
        </div>
        <IconButton icon="x" label="Close" size="sm" onClick={dismiss} disabled={!dismissible} />
      </div>
      <div className="drawer-body">{children}</div>
      {footer && <div className="drawer-foot">{footer}</div>}
    </>
  );
  return (
    <dialog ref={ref} className="drawer" aria-labelledby={`${id}-title`} onClick={onClick}>
      {open &&
        (onSubmit ? (
          <form
            className="drawer-box"
            noValidate
            onSubmit={event => {
              // One of another form inside (an item added in a dialog of its own) is no save of this one.
              if (event.target !== event.currentTarget) return;
              onSubmit(event);
              checking.current = true;
              setTimeout(check);
            }}
            onPointerDownCapture={moved}
            onKeyDownCapture={moved}
            onClickCapture={pressed}
            onChange={event => {
              const field = event.target as Element;
              if (field.closest('dialog') === ref.current && !field.matches('[type=search], [data-view-only]')) setTouched(true);
            }}>
            {content}
          </form>
        ) : (
          <div className="drawer-box">{content}</div>
        ))}
    </dialog>
  );
}

// --------------------------------------------------------------- confirm --

type ConfirmOptions = {
  title: ReactNode;
  body?: ReactNode;
  /** The confirm button's label: the verb ("Delete job", "Suspend Sam"). */
  confirmLabel: string;
  /** The other button, when "Cancel" would not say what it does. */
  cancelLabel?: string;
  /** While `action` runs ("Deleting…"). */
  pendingLabel?: string;
  /** `danger` (default) for destructive actions, `primary` for the rest. */
  tone?: 'danger' | 'primary';
  /**
   * The work itself. The dialog stays open with the button pending while it
   * runs; a failure shows in the dialog in words (try again or cancel).
   */
  action?: () => Promise<unknown>;
};

const ConfirmContext = createContext<((options: ConfirmOptions) => Promise<boolean>) | null>(null);

/**
 * `const confirm = useConfirm();` then
 * `await confirm({title: 'Delete this job?', confirmLabel: 'Delete job', action: () => remove.mutateAsync(id)})`.
 * Resolves `true` once the action succeeded (or confirmed, without one), `false` on cancel.
 */
export function useConfirm() {
  const confirm = useContext(ConfirmContext);
  if (!confirm) throw new Error('useConfirm() needs <ConfirmProvider> (the portal shell mounts it).');
  return confirm;
}

export function ConfirmProvider({children}: {children: ReactNode}) {
  const [request, setRequest] = useState<(ConfirmOptions & {resolve: (ok: boolean) => void}) | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = useCallback(
    (options: ConfirmOptions) =>
      new Promise<boolean>(resolve => {
        setError(null);
        setPending(false);
        setRequest({...options, resolve});
      }),
    []
  );
  const close = useCallback(
    (ok: boolean) => {
      request?.resolve(ok);
      setRequest(null);
    },
    [request]
  );
  const run = async () => {
    if (!request) return;
    if (!request.action) return close(true);
    setPending(true);
    setError(null);
    try {
      await request.action();
      setPending(false);
      close(true);
    } catch (err) {
      setPending(false);
      setError(err instanceof Error ? err.message : 'That did not work. Try again.');
    }
  };
  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <Modal
        open={request !== null}
        onClose={() => close(false)}
        dismissible={!pending}
        size="sm"
        title={request?.title}
        footer={
          <>
            <Button variant="secondary" onClick={() => close(false)} disabled={pending}>
              {request?.cancelLabel ?? (request?.confirmLabel?.startsWith('Cancel') ? 'Go back' : 'Cancel')}
            </Button>
            <Button variant={request?.tone ?? 'danger'} pending={pending} pendingLabel={request?.pendingLabel} onClick={() => void run()}>
              {request?.confirmLabel}
            </Button>
          </>
        }>
        {request?.body && <p className="modal-text">{request.body}</p>}
        {error && <Notice tone="danger">{error}</Notice>}
      </Modal>
    </ConfirmContext.Provider>
  );
}

// ----------------------------------------------------------------- toast --

type ToastTone = 'success' | 'info' | 'danger';
type ToastItem = {id: number; tone: ToastTone; message: string};
type Toaster = Record<ToastTone, (message: string) => void>;

const ToastContext = createContext<Toaster | null>(null);

/**
 * A short message after an action, at the bottom of the screen for 5 s:
 * `toast.success('Job posted.')`. For the result of a save that leaves the
 * screen (a drawer closed, a row removed). Errors that need fixing stay next
 * to the action instead (in the form, in the dialog).
 */
export function useToast() {
  const toast = useContext(ToastContext);
  if (!toast) throw new Error('useToast() needs <ToastProvider> (the portal shell mounts it).');
  return toast;
}

export function ToastProvider({children}: {children: ReactNode}) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const next = useRef(1);
  const dismiss = useCallback((id: number) => setItems(current => current.filter(item => item.id !== id)), []);
  const toaster = useMemo<Toaster>(() => {
    const push = (tone: ToastTone) => (message: string) => {
      const id = next.current++;
      setItems(current => [...current.slice(-2), {id, tone, message}]);
      window.setTimeout(() => dismiss(id), 5000);
    };
    return {success: push('success'), info: push('info'), danger: push('danger')};
  }, [dismiss]);
  // In the top layer, over an open drawer or dialog: each new message comes to the front.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = box.current;
    if (!node || typeof node.showPopover !== 'function') return;
    if (node.matches(':popover-open')) node.hidePopover();
    if (items.length) node.showPopover();
  }, [items]);
  const icons: Record<ToastTone, IconName> = {success: 'check-circle', info: 'info', danger: 'alert'};
  return (
    <ToastContext.Provider value={toaster}>
      {children}
      <div ref={box} className="toasts" popover="manual" role="status" aria-live="polite">
        {items.map(item => (
          <div key={item.id} className={`toast toast-${item.tone}`}>
            <Icon name={icons[item.tone]} size={18} />
            <span>{item.message}</span>
            <IconButton icon="x" label="Dismiss" size="sm" onClick={() => dismiss(item.id)} />
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

// ------------------------------------------------------------------ menu --

export type MenuItem =
  | {
      label: string;
      icon?: IconName;
      onSelect: () => void;
      danger?: boolean;
      disabled?: boolean;
      /** One of a set of choices (the theme): shown with a check, announced as checked. */
      checked?: boolean;
    }
  | 'separator';

/** Every item a keyboard can reach: plain items and choices. */
const MENU_ITEMS = '[role="menuitem"]:not(:disabled), [role="menuitemradio"]:not(:disabled)';

/**
 * A dropdown of actions: a row's "More" (⋯), the user menu. Keyboard: Enter /
 * Space / ↓ open it, ↑ ↓ move, Esc closes and returns focus. Put the row's
 * MAIN action on the row; the rest (and every destructive one) in here.
 *
 * Positioned `fixed` from the trigger, so a table's scroll box never clips it
 * (set through the CSSOM, which the CSP allows; never a `style=""` attribute).
 * Drawn at the end of <body> (a portal): inside an element with `backdrop-filter`,
 * `transform` or `filter` (the top bar), `fixed` is measured from THAT element, and
 * the menu opened off screen.
 */
export function Menu({
  items,
  label,
  trigger,
  icon = 'more',
  header,
  disabled,
  align = 'end',
}: {
  items: MenuItem[];
  /** Shown at the top, not focusable (the user menu: who is signed in). */
  header?: ReactNode;
  /** What the menu is for ("Actions for Sam Rivera"): the trigger's label. */
  label: string;
  /** A custom trigger's content (the user menu's avatar); default ⋯. */
  trigger?: ReactNode;
  /** The default trigger's icon (⋯); another one for a menu of one kind of action (copy to…). */
  icon?: IconName;
  disabled?: boolean;
  align?: 'start' | 'end';
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const actions = items.filter((item): item is Exclude<MenuItem, 'separator'> => item !== 'separator');

  const focusItem = (index: number) => {
    const nodes = list.current?.querySelectorAll<HTMLButtonElement>(MENU_ITEMS);
    if (!nodes?.length) return;
    nodes[(index + nodes.length) % nodes.length]?.focus();
  };
  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };

  useLayoutEffect(() => {
    if (!open || !button.current || !list.current) return;
    const place = () => {
      const rect = button.current!.getBoundingClientRect();
      const menu = list.current!;
      const below = window.innerHeight - rect.bottom > menu.offsetHeight + 12;
      // Neither side is tall enough (a phone on its side): from the top, and the menu itself scrolls.
      menu.style.top = `${below ? rect.bottom + 6 : Math.max(8, rect.top - menu.offsetHeight - 6)}px`;
      const left = align === 'end' ? rect.right - menu.offsetWidth : rect.left;
      menu.style.left = `${Math.max(8, Math.min(left, window.innerWidth - menu.offsetWidth - 8))}px`;
    };
    place();
    focusItem(0);
    const outside = (event: PointerEvent) => {
      if (!list.current?.contains(event.target as Node) && !button.current?.contains(event.target as Node)) close(false);
    };
    const away = (event: Event) => {
      if (!(event.target instanceof Node && list.current?.contains(event.target))) close(false);
    };
    document.addEventListener('pointerdown', outside);
    window.addEventListener('resize', away);
    window.addEventListener('scroll', away, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('resize', away);
      window.removeEventListener('scroll', away, true);
    };
  }, [open, align]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const nodes = [...(list.current?.querySelectorAll<HTMLButtonElement>(MENU_ITEMS) ?? [])];
    const at = nodes.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown') focusItem(at + 1);
    else if (event.key === 'ArrowUp') focusItem(at - 1);
    else if (event.key === 'Home') focusItem(0);
    else if (event.key === 'End') focusItem(nodes.length - 1);
    else if (event.key === 'Tab') return close(false);
    // Inside a drawer only the menu closes.
    else if (event.key === 'Escape') close();
    else return;
    event.preventDefault();
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className={trigger ? 'menu-trigger' : 'button button-ghost button-sm icon-button'}
        aria-label={label}
        title={trigger ? undefined : label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        disabled={disabled || actions.length === 0}
        onClick={() => setOpen(value => !value)}
        onKeyDown={event => {
          if (event.key === 'ArrowDown' && !open) {
            event.preventDefault();
            setOpen(true);
          }
        }}>
        {trigger ?? <Icon name={icon} size={16} />}
      </button>
      {open &&
        createPortal(
          <div ref={list} id={id} className="menu" role="menu" aria-label={label} onKeyDown={onKeyDown}>
            {header && <div className="menu-header">{header}</div>}
            {items.map((item, i) =>
              item === 'separator' ? (
                <div key={`s${i}`} className="menu-separator" role="separator" />
              ) : (
                <button
                  key={item.label}
                  type="button"
                  role={item.checked === undefined ? 'menuitem' : 'menuitemradio'}
                  aria-checked={item.checked}
                  className={item.danger ? 'menu-item menu-item-danger' : 'menu-item'}
                  disabled={item.disabled}
                  tabIndex={-1}
                  onClick={() => {
                    close();
                    item.onSelect();
                  }}>
                  {item.icon && <Icon name={item.icon} size={16} />}
                  {item.label}
                  {item.checked && <Icon name="check" size={16} className="menu-item-check" />}
                </button>
              )
            )}
          </div>,
          // What is outside an open dialog can't be pressed.
          button.current?.closest('dialog') ?? document.body
        )}
    </>
  );
}
