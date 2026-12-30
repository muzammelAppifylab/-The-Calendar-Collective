import {useCallback} from 'react';

import {ApiError} from '../api';
import {useConfirm} from '../ui';
import {keptUntil} from './time-picker';

/** The question before staff take a time kept by email for somebody on a waiting list; null: refused for another reason. */
export function keptQuestion(error: unknown) {
  if (!(error instanceof ApiError) || !error.fields.keptUntil) return null;
  return {
    title: `This time is kept for ${error.fields.kept}`,
    body: `They were emailed that it is theirs until ${keptUntil(error.fields.keptUntil)}. If you take it, they are emailed that it is gone and stay on the waiting list.`,
    confirmLabel: 'Take it anyway',
    cancelLabel: 'Choose another time',
  };
}

/** Sends a booking, a move or an approval; when its time is kept for somebody waiting, asks, then sends it again. Null: they chose not to. */
export function useTakeKept() {
  const confirm = useConfirm();
  return useCallback(
    async <T,>(send: (take?: true) => Promise<T>): Promise<T | null> => {
      try {
        return await send();
      } catch (error) {
        const question = keptQuestion(error);
        if (!question) throw error;
        return (await confirm(question)) ? send(true) : null;
      }
    },
    [confirm]
  );
}
