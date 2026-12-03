import type { ReactNode } from 'react';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueueProvider } from '../src/api/queue-provider';
import { TooltipProvider } from '../src/components/ui/tooltip';
import { LanguageProvider } from '../src/i18n/language-provider';

/** Render inside the app's providers, in English, with polling effectively off. */
export function renderApp(ui: ReactNode, { route = '/' }: { route?: string } = {}) {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <LanguageProvider initialLang="en">
        <QueueProvider pollMs={60_000}>
          <TooltipProvider>{ui}</TooltipProvider>
        </QueueProvider>
      </LanguageProvider>
    </MemoryRouter>,
  );
}
