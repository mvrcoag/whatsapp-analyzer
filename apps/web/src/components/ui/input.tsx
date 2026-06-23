import * as React from "react";
import { cn } from "../../lib/utils.js";

export function Input({ className, ...props }: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn("shadcn-input", className)} {...props} />;
}
