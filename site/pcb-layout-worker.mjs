import { planLayout } from './pcb-layout.mjs';

self.onmessage = ({ data: { board, args } }) => {
  try {
    self.postMessage(planLayout(board, args));
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};

// Already-open clients use unnamed workers and expect the result first.
if (self.name === 'Layout') self.postMessage({ ready: true });
