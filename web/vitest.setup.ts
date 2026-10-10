import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

afterEach(() => {
  cleanup();
});

// jsdom no implementa scrollIntoView (lo usa AiChatPanel).
Element.prototype.scrollIntoView = vi.fn();
