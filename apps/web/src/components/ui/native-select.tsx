import * as React from "react";
import { cn } from "../../lib/utils.js";

export function NativeSelect({ className, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn("shadcn-select", className)} {...props} />;
}
