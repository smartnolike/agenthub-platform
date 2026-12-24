import React, { useEffect } from "react";
import { CheckCircle2, X, XCircle } from "lucide-react";

interface ToastProps {
  message: string;
  type?: "success" | "error";
  onClose: () => void;
  durationMs?: number;
}

export function Toast({ message, type = "success", onClose, durationMs = 3200 }: ToastProps) {
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(onClose, durationMs);
    return () => clearTimeout(timer);
  }, [message, durationMs, onClose]);

  if (!message) return null;

  const isErr = type === "error";
  return (
    <div className="fixed bottom-5 right-5 z-[60] max-w-sm animate-in fade-in slide-in-from-bottom-2 duration-200">
      <div
        className={`flex items-center gap-2.5 px-4 py-3 rounded-xl border shadow-2xl backdrop-blur-md text-xs font-medium ${
          isErr
            ? "bg-rose-950/90 border-rose-700/70 text-rose-200"
            : "bg-zinc-900/95 border-emerald-500/40 text-emerald-200"
        }`}
      >
        {isErr ? (
          <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
        ) : (
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
        )}
        <span className="flex-1 leading-relaxed">{message}</span>
        <button onClick={onClose} className="text-zinc-400 hover:text-white p-0.5">
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
