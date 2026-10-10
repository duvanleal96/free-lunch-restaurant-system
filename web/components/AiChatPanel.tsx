'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { ChatMessage } from '@/hooks/use-ai-chat';
import { cx } from '@/lib/format';
import { IconSend, IconSparkles } from '@/components/icons';

export interface AiChatPanelProps {
  readonly messages: readonly ChatMessage[];
  readonly onSend: (message: string) => void;
  readonly isPending?: boolean;
}

const SUGGESTIONS = [
  '¿Por qué va tan lento?',
  '¿Cómo está la bodega?',
  '¿Alcanzan los ingredientes?',
] as const;

/**
 * Copiloto del gerente. Solo renderiza y emite eventos: la llamada al
 * servicio de IA vive en `useAiChat`. Si la IA falla, el hook inserta un
 * mensaje amable en la conversación y el tablero no se ve afectado.
 */
export function AiChatPanel({ messages, onSend, isPending = false }: AiChatPanelProps) {
  const [draft, setDraft] = useState('');
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'nearest' });
  }, [messages.length, isPending]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (isPending || draft.trim().length === 0) return;
    onSend(draft);
    setDraft('');
  };

  return (
    <div className="flex flex-col gap-3">
      <div
        className="flex max-h-72 min-h-32 flex-col gap-2 overflow-y-auto rounded-lg bg-slate-50 p-3"
        role="log"
        aria-live="polite"
        aria-label="Conversación con el asistente"
      >
        {messages.length === 0 ? (
          <p className="m-auto max-w-xs text-center text-sm text-slate-500">
            Pregúntame lo que quieras sobre la jornada. Respondo con los datos reales del
            restaurante; si no tengo el dato, te lo digo.
          </p>
        ) : (
          messages.map((message) => (
            <div
              key={message.id}
              className={cx(
                'max-w-[85%] rounded-lg px-3 py-2 text-sm',
                message.role === 'user'
                  ? 'self-end bg-orange-600 text-white'
                  : 'self-start bg-white text-slate-700 ring-1 ring-slate-200 ring-inset',
              )}
            >
              {message.text}
            </div>
          ))
        )}
        {isPending ? (
          <p className="self-start text-xs text-slate-500">El asistente está escribiendo…</p>
        ) : null}
        <div ref={endRef} />
      </div>

      {messages.length === 0 ? (
        <div className="flex flex-wrap gap-2">
          {SUGGESTIONS.map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              disabled={isPending}
              onClick={() => onSend(suggestion)}
              className="inline-flex items-center gap-1.5 rounded-full border border-slate-300 px-3 py-1.5 text-xs text-slate-600 transition hover:border-orange-400 hover:text-orange-700 disabled:opacity-50"
            >
              <IconSparkles className="h-3.5 w-3.5" />
              {suggestion}
            </button>
          ))}
        </div>
      ) : null}

      <form onSubmit={handleSubmit} className="flex items-center gap-2">
        <label htmlFor="ai-chat-input" className="sr-only">
          Escribe tu pregunta al asistente
        </label>
        <input
          id="ai-chat-input"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          disabled={isPending}
          maxLength={1000}
          placeholder="Escribe tu pregunta…"
          className="h-11 w-full min-w-0 rounded-lg border border-slate-300 px-3 text-sm text-slate-900 focus:border-orange-500 focus:ring-2 focus:ring-orange-200 focus:outline-none disabled:bg-slate-50"
        />
        <button
          type="submit"
          disabled={isPending || draft.trim().length === 0}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:bg-slate-300"
          aria-label="Enviar pregunta"
        >
          <IconSend className="h-4 w-4" />
        </button>
      </form>
    </div>
  );
}
