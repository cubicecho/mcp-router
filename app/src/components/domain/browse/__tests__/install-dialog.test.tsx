import type { RegistryServer } from '@mcp-router/shared';
import { screen, waitFor } from '@testing-library/react';
import userEvent, { PointerEventsCheckLevel } from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InstallDialog } from '@/components/domain/browse/install-dialog';
import * as api from '@/lib/api';
import { renderWithProviders } from '@/render-with-providers';

const SERVER: RegistryServer = {
  name: 'io.github.acme/weather-server',
  description: 'Weather tools',
  version: '1.2.3',
  packages: [
    {
      registryType: 'npm',
      identifier: '@acme/weather-server',
      version: '1.2.3',
      environmentVariables: [
        { name: 'WEATHER_API_KEY', description: 'API key', isRequired: true, isSecret: true },
        { name: 'UNITS', default: 'metric' },
      ],
    },
  ],
};

function renderDialog(onInstalled = vi.fn()) {
  renderWithProviders(
    <InstallDialog registry="official" server={SERVER} open onOpenChange={vi.fn()} onInstalled={onInstalled} />,
  );
  return { onInstalled };
}

describe('InstallDialog', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('prefills the local name from the registry name and validates it', async () => {
    const user = userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never });
    const installSpy = vi.spyOn(api, 'installServer');
    renderDialog();

    const nameInput = screen.getByLabelText('Local name');
    expect(nameInput).toHaveValue('weather-server');

    await user.clear(nameInput);
    await user.type(nameInput, 'Invalid Name!');

    expect(screen.getByText(/lowercase alphanumerics/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Install' })).toBeDisabled();
    expect(installSpy).not.toHaveBeenCalled();
  });

  it('renders env var inputs with secrets masked and defaults prefilled', () => {
    renderDialog();

    const secret = screen.getByLabelText(/WEATHER_API_KEY/);
    expect(secret).toHaveAttribute('type', 'password');
    expect(screen.getByLabelText(/UNITS/)).toHaveValue('metric');
  });

  it('submits an InstallRequest with source.type registry and calls onInstalled', async () => {
    const user = userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never });
    const installSpy = vi.spyOn(api, 'installServer').mockResolvedValue({
      id: '00000000-0000-4000-8000-000000000001',
      config: {
        name: 'weather-server',
        enabled: true,
        source: { type: 'registry', registry: 'official', serverName: SERVER.name },
        transport: { type: 'stdio', command: 'node', args: [] },
        env: {},
        envMeta: {},
        isolation: 'shared',
        forwardCaller: true,
        forwardHeaders: [],
      },
    });
    const { onInstalled } = renderDialog();

    await user.type(screen.getByLabelText(/WEATHER_API_KEY/), 'abc123');
    await user.click(screen.getByRole('button', { name: 'Install' }));

    await waitFor(() => expect(onInstalled).toHaveBeenCalledWith('weather-server'));
    expect(installSpy).toHaveBeenCalledWith({
      name: 'weather-server',
      source: { type: 'registry', registry: 'official', serverName: SERVER.name, version: '1.2.3' },
      packageSelector: '0',
      env: { WEATHER_API_KEY: 'abc123', UNITS: 'metric' },
      enabled: true,
    });
  });
});
