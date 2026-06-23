import type { ReactNode } from "react";
import { Button } from "./ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog.js";

export function ConfirmationDialog({ open, title, description, confirmLabel, pendingLabel = "Working…", pending, danger = false, onOpenChange, onConfirm, children }: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  pendingLabel?: string;
  pending: boolean;
  danger?: boolean;
  onOpenChange(open: boolean): void;
  onConfirm(): void;
  children?: ReactNode;
}) {
  return <Dialog open={open} onOpenChange={(nextOpen) => { if (!pending) onOpenChange(nextOpen); }}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      {children}
      <DialogFooter>
        <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>Cancel</Button>
        <Button className={danger ? "danger-button" : ""} onClick={onConfirm} disabled={pending}>{pending ? pendingLabel : confirmLabel}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
