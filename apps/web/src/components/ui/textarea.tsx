import * as React from "react";
import { cn } from "../../lib/utils.js";

export function Textarea({ className, ...props }: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cn("shadcn-textarea", className)} {...props} />;
}
