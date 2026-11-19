import { useEffect, type ReactNode } from "react";
import { createStore, useStore } from "../state/store";
import { Close } from "./icons";

type ModalState = { title: string; body: ReactNode; footer?: ReactNode; onClose?: () => void } | null;

const modalStore = createStore<{ modal: ModalState }>({ modal: null });

export function openModal(modal: NonNullable<ModalState>): void {
  modalStore.set({ modal });
}

export function closeModal(): void {
  const m = modalStore.get().modal;
  modalStore.set({ modal: null });
  m?.onClose?.();
}

/** Promise-based confirm dialog. */
export function confirmDialog(opts: { title: string; message: ReactNode; confirmLabel: string; danger?: boolean }): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v: boolean) => {
      if (settled) return;
      settled = true;
      modalStore.set({ modal: null });
      resolve(v);
    };
    openModal({
      title: opts.title,
      body: <p className="modal-text">{opts.message}</p>,
      onClose: () => done(false),
      footer: (
        <>
          <button className="btn" onClick={() => done(false)}>
            Cancel
          </button>
          <button className={`btn ${opts.danger ? "btn-danger" : "btn-primary"}`} onClick={() => done(true)} autoFocus>
            {opts.confirmLabel}
          </button>
        </>
      ),
    });
  });
}

export function ModalHost() {
  const { modal } = useStore(modalStore);
  useEffect(() => {
    if (!modal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopImmediatePropagation();
        closeModal();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [modal]);

  if (!modal) return null;
  return (
    <div className="modal-backdrop" onMouseDown={closeModal}>
      <div className="modal" role="dialog" aria-label={modal.title} onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{modal.title}</h3>
          <button className="icon-btn" onClick={closeModal} aria-label="Close">
            <Close size={15} />
          </button>
        </div>
        <div className="modal-body">{modal.body}</div>
        {modal.footer && <div className="modal-foot">{modal.footer}</div>}
      </div>
    </div>
  );
}
