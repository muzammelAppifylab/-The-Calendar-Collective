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

function useDialog(open: boolean, onClose: () => void, dismissible: boolean) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    // Another way to close than Esc (a Back gesture): the browser closes the dialog unless we say no (a save is running).
    const cancel = (event: Event) => {
      // A file picker inside, closed without a file, says "cancel" too, and it bubbles.
      if (event.target !== dialog) return;
      event.preventDefault();
      if (dismissible) onClose();
    };
    // The browser can close it without asking (a second Back gesture): open again, then the same question as before.
    const closed = () => {
      if (!open) return;
      dialog.showModal();
      if (dismissible) onClose();
    };
    dialog.addEventListener('cancel', cancel);
    dialog.addEventListener('close', closed);
    return () => {
      dialog.removeEventListener('cancel', cancel);
      dialog.removeEventListener('close', closed);
    };
  }, [open, onClose, dismissible]);
  // A click on the backdrop (the dialog box itself, outside its content) closes it.
  const onClick = (event: React.MouseEvent<HTMLDialogElement>) => {
    if (dismissible && event.target === event.currentTarget) onClose();
  };
  // Esc is ours: left to Chrome, one press can close every open dialog at once. A menu inside that used it has said so.
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (dismissible) onClose();
  };
  return {ref, onClick, onKeyDown};
}

type Unsaved = {mark: (part: string, unsaved: boolean) => void; leave: () => void};
const UnsavedContext = createContext<Unsaved | null>(null);

/** A part of a dialog with its own Save (a note, an invite) says that something typed in it isn't saved yet. */
export function useUnsaved(unsaved: boolean) {
  const mark = useContext(UnsavedContext)?.mark;
  const part = useId();
  useEffect(() => {
    mark?.(part, unsaved);
    return () => mark?.(part, false);
  }, [mark, part, unsaved]);
}

/** The Close button of a dialog that only shows things, with parts that save themselves: asks before losing what is typed in one. */
export function CloseButton({children = 'Close'}: {children?: ReactNode}) {
  return (
    <Button variant="secondary" onClick={useContext(UnsavedContext)?.leave}>
      {children}
    </Button>
  );
}

/** Closing a dialog, asking first when something in it would be lost. */
function useLeave(open: boolean, onClose: () => void, unsaved: boolean | undefined) {
  const confirm = useContext(ConfirmContext);
  const typed = useRef(false);
  const parts = useRef(new Set<string>());
  useEffect(() => {
    if (open) typed.current = false;
  }, [open]);
  const leave = useCallback(() => {
    const lost = (unsaved ?? typed.current) || parts.current.size > 0;
    if (!lost || !confirm) return onClose();
    void confirm({title: 'Leave without saving?', body: 'What you typed here is lost.', confirmLabel: 'Leave', cancelLabel: 'Keep editing'}).then(ok => ok && onClose());
  }, [confirm, onClose, unsaved]);
  const mark = useCallback((part: string, on: boolean) => void (on ? parts.current.add(part) : parts.current.delete(part)), []);
  const context = useMemo(() => ({mark, leave}), [mark, leave]);
  return {leave, typed, context};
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
  /** Something typed here would be lost: Esc, the backdrop and × ask first. A `Drawer` with `onSubmit` sees typing by itself. */
  unsaved?: boolean;
  size?: 'sm' | 'md' | 'lg';
};

/**
 * A centred dialog for a short task or a question (invite someone, rename,
 * confirm). Long forms and record details belong in a `Drawer`.
 */
export function Modal({open, onClose, title, description, children, footer, dismissible = true, unsaved = false, size = 'md'}: DialogProps) {
  const {leave, context} = useLeave(open, onClose, unsaved);
  const {ref, onClick, onKeyDown} = useDialog(open, leave, dismissible);
  const id = useId();
  return (
    <dialog ref={ref} className={`modal modal-${size}`} aria-labelledby={`${id}-title`} onClick={onClick} onKeyDown={onKeyDown}>
      {open && (
        <UnsavedContext.Provider value={context}>
          <div className="modal-box">
            <div className="modal-head">
              <div>
                <h2 id={`${id}-title`}>{title}</h2>
                {description && <p>{description}</p>}
              </div>
              <IconButton icon="x" label="Close" size="sm" onClick={leave} disabled={!dismissible} />
            </div>
            {children && <div className="modal-body">{children}</div>}
            {footer && <div className="modal-foot">{footer}</div>}
          </div>
        </UnsavedContext.Provider>
      )}
    </dialog>
  );
}

/**
 * A panel that slides in from the right: a create / edit form, a record's
 * details, a filter panel. Put the form's `<form>` around the WHOLE drawer
 * content (pass it as `as="form"` props) so the footer's submit button works.
 * In a form, Esc, a click beside it and × first ask once something was typed: only Cancel throws it away unasked.
 */
export function Drawer({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  dismissible = true,
  unsaved,
  onSubmit,
}: DialogProps & {onSubmit?: (event: React.FormEvent<HTMLFormElement>) => void}) {
  const {leave, typed, context} = useLeave(open, onClose, unsaved);
  const {ref, onClick, onKeyDown} = useDialog(open, leave, dismissible);
  const id = useId();
  const content = (
    <UnsavedContext.Provider value={context}>
      <div className="drawer-head">
        <div>
          <h2 id={`${id}-title`}>{title}</h2>
          {description && <p>{description}</p>}
        </div>
        <IconButton icon="x" label="Close" size="sm" onClick={leave} disabled={!dismissible} />
      </div>
      <div className="drawer-body">{children}</div>
      {footer && <div className="drawer-foot">{footer}</div>}
    </UnsavedContext.Provider>
  );
  return (
    <dialog ref={ref} className="drawer" aria-labelledby={`${id}-title`} onClick={onClick} onKeyDown={onKeyDown}>
      {open &&
        (onSubmit ? (
          <form
            className="drawer-box"
            noValidate
            onSubmit={onSubmit}
            onClick={event => {
              // A switch is a button: turning it is a change too, and no `change` event says so.
              const target = event.target as Element;
              if (event.currentTarget.contains(target) && target.closest('[role="switch"]')) typed.current = true;
            }}
            onChange={event => {
              // Another form opened from this one passes its changes on; and looking for something isn't work to lose.
              if (!event.currentTarget.contains(event.target as Node)) return;
              if (!(event.target instanceof HTMLInputElement && event.target.type === 'search')) typed.current = true;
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
              {request?.cancelLabel ?? 'Cancel'}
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
/** One thing to do next, right there in the message ("Copy link"): it stays longer, and goes once pressed. */
export type ToastAction = {label: string; onSelect: () => void};
type ToastItem = {id: number; tone: ToastTone; message: string; action?: ToastAction};
type Toaster = Record<ToastTone, (message: string, action?: ToastAction) => void>;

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
    const push = (tone: ToastTone) => (message: string, action?: ToastAction) => {
      const id = next.current++;
      setItems(current => [...current.slice(-2), {id, tone, message, action}]);
      window.setTimeout(() => dismiss(id), action ? 12_000 : 5000);
    };
    return {success: push('success'), info: push('info'), danger: push('danger')};
  }, [dismiss]);
  const icons: Record<ToastTone, IconName> = {success: 'check-circle', info: 'info', danger: 'alert'};
  return (
    <ToastContext.Provider value={toaster}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {items.map(item => (
          <div key={item.id} className={`toast toast-${item.tone}`}>
            <Icon name={icons[item.tone]} size={18} />
            <span>{item.message}</span>
            {item.action && (
              <Button
                variant="link"
                size="sm"
                onClick={() => {
                  item.action!.onSelect();
                  dismiss(item.id);
                }}>
                {item.action.label}
              </Button>
            )}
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
