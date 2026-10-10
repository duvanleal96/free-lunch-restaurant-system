'use client';

import { useCallback, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { ChatRequest } from '@restaurant/contracts';
import { sendChat } from '@/lib/api/ai';

export interface ChatMessage {
  readonly id: string;
  readonly role: 'user' | 'model';
  readonly text: string;
}

export interface UseAiChatResult {
  readonly messages: readonly ChatMessage[];
  readonly send: (message: string) => void;
  readonly isPending: boolean;
  readonly isError: boolean;
}

const HISTORY_LIMIT = 20;

/**
 * Copiloto del gerente. El historial es estado de interfaz (no de servidor),
 * por eso vive en `useState`; la llamada a la red la hace `lib/api/ai`.
 *
 * CRITERIO-4.4: si la IA falla, el fallo se convierte en un mensaje amable
 * dentro del chat. No se propaga, no rompe el dashboard y no muestra códigos.
 */
export function useAiChat(): UseAiChatResult {
  const [messages, setMessages] = useState<readonly ChatMessage[]>([]);

  const mutation = useMutation({
    mutationFn: ({ message, history }: { message: string; history: ChatRequest['history'] }) =>
      sendChat(message, history),
    onSuccess: (response) => {
      setMessages((current) => [
        ...current,
        { id: `model-${Date.now()}`, role: 'model', text: response.reply },
      ]);
    },
    onError: () => {
      setMessages((current) => [
        ...current,
        {
          id: `model-error-${Date.now()}`,
          role: 'model',
          text: 'No pude responder en este momento. El resto del tablero sigue funcionando con normalidad; vuelve a preguntarme en un minuto.',
        },
      ]);
    },
    retry: false,
    throwOnError: false,
  });

  const { mutate, isPending } = mutation;

  const send = useCallback(
    (message: string) => {
      const text = message.trim();
      if (text.length === 0 || isPending) return;

      const history: ChatRequest['history'] = messages
        .slice(-HISTORY_LIMIT)
        .map((entry) => ({ role: entry.role, text: entry.text }));

      setMessages((current) => [
        ...current,
        { id: `user-${Date.now()}`, role: 'user', text },
      ]);
      mutate({ message: text, history });
    },
    [messages, mutate, isPending],
  );

  return { messages, send, isPending, isError: mutation.isError };
}
