import type { ReactNode } from "react";
import { Brand } from "../brand";

export function AuthFrame({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <main className="mx-auto max-w-lg px-6 py-12 sm:py-20">
      <Brand />
      <div className="mt-6 rounded-3xl border border-line bg-white p-6 shadow-sm sm:p-9">
        {children}
      </div>
    </main>
  );
}
