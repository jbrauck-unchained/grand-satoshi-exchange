import { ReactNode, useEffect } from "react";
import { createPortal } from "react-dom";
import styles from "./Modal.module.css";

/**
 * Fixed widths so a modal keeps its size as its content changes: small for
 * confirmations, medium for most dialogs and wizards, large for editors.
 */
export type ModalSize = "sm" | "md" | "lg";

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  size?: ModalSize;
  /** Keep the body at least this tall (px), so multi-step content doesn't jump. */
  minBodyHeight?: number;
}

export function Modal({
  isOpen,
  onClose,
  title,
  children,
  size = "md",
  minBodyHeight,
}: ModalProps): JSX.Element | null {
  // Close on Escape key
  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isOpen) {
        onClose();
      }
    };

    document.addEventListener("keydown", handleEscape);
    return () => document.removeEventListener("keydown", handleEscape);
  }, [isOpen, onClose]);

  // Prevent body scroll when modal is open
  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }

    return () => {
      document.body.style.overflow = "";
    };
  }, [isOpen]);

  if (!isOpen) {
    console.log("[Modal] Not rendering - isOpen is false");
    return null;
  }

  console.log("[Modal] Rendering modal - title:", title);

  const handleOverlayClick = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) {
      onClose();
    }
  };

  return createPortal(
    <div className={styles.overlay} onClick={handleOverlayClick}>
      <div
        className={`${styles.modal} ${styles[size]}`}
        role="dialog"
        aria-label={title || undefined}
      >
        <div className={styles.header}>
          <h2 className={styles.title}>{title}</h2>
          <button
            className={styles.closeButton}
            onClick={onClose}
            aria-label="Close"
          >
            ×
          </button>
        </div>
        <div className={styles.content} style={{ minHeight: minBodyHeight }}>
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
}
