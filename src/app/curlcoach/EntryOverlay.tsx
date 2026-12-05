"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";

/** Stays inside the entry form: closing a panel never unmounts its draft controls. */
export default function EntryOverlay({
  title,
  description,
  children,
  className = "",
  inline = false,
  autoOpen = false,
  onOpen,
  onDone,
  onClose,
  doneLabel = "Done",
  doneDisabled = false,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
  inline?: boolean;
  autoOpen?: boolean;
  onOpen?: () => void;
  onDone?: () => void | false;
  onClose?: () => void;
  doneLabel?: string;
  doneDisabled?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (autoOpen && !dialog.current?.open) trigger.current?.click();
  }, [autoOpen]);
  function close() {
    dialog.current?.close();
  }
  if (inline) return <>{children}</>;
  return (
    <div className={`entry-overlay ${className}`}>
      <button
        ref={trigger}
        className="entry-overlay-trigger"
        type="button"
        aria-label={title}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          onOpen?.();
          dialog.current?.showModal();
          setOpen(true);
        }}
      >
        <span>
          <strong>{title}</strong>
          {description && <small>{description}</small>}
        </span>
        <span aria-hidden="true">↗</span>
      </button>
      <dialog
        ref={dialog}
        className="entry-dialog"
        aria-labelledby={titleId}
        onClose={() => {
          setOpen(false);
          onClose?.();
          trigger.current?.focus();
        }}
        onClick={(event) => {
          if (event.target !== event.currentTarget) return;
          const box = event.currentTarget.getBoundingClientRect();
          if (
            event.clientX < box.left ||
            event.clientX > box.right ||
            event.clientY < box.top ||
            event.clientY > box.bottom
          )
            close();
        }}
      >
        <header className="entry-dialog-heading">
          <h2 id={titleId}>{title}</h2>
          <button type="button" aria-label={`Close ${title}`} onClick={close}>
            ×
          </button>
        </header>
        <div className="entry-dialog-content">{children}</div>
        <footer>
          <button
            type="button"
            disabled={doneDisabled}
            onClick={() => {
              if (onDone?.() !== false) close();
            }}
          >
            {doneLabel}
          </button>
        </footer>
      </dialog>
    </div>
  );
}
