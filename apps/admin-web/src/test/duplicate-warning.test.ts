import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { fetchWithWarning } from '../../../shared/duplicate-warning';

const request = { method: 'POST', body: JSON.stringify({ requestId: 'same-operation' }) };
const mockFetch = vi.fn();
beforeEach(() => {
  vi.stubGlobal('fetch', mockFetch);
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function (value = '') {
    this.returnValue = value;
    this.dispatchEvent(new Event('close'));
  };
});
afterEach(() => {
  vi.unstubAllGlobals();
  mockFetch.mockReset();
  document.body.replaceChildren();
});

async function choose(label: string) {
  mockFetch.mockResolvedValueOnce(Response.json({ code: 'DUPLICATE_WARNING', message: 'Trùng số tiền.' }, { status: 409 }));
  mockFetch.mockResolvedValueOnce(Response.json({ success: true }, { status: 201 }));
  const result = fetchWithWarning('/payments', request);
  await waitFor(() => expect(document.querySelector('dialog')).not.toBeNull());
  const button = Array.from(document.querySelectorAll('button')).find(b => b.textContent === label);
  button!.click();
  return result;
}

it('keeps the form without another write when the user goes back', async () => {
  expect((await choose('Kiểm tra lại')).status).toBe(409);
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

it('confirms once with the same payload and no warning header', async () => {
  expect((await choose('Vẫn lưu')).status).toBe(201);
  expect(mockFetch).toHaveBeenCalledTimes(2);
  expect(mockFetch.mock.calls[0][1].headers.get('X-Duplicate-Check')).toBe('warn');
  expect(mockFetch.mock.calls[1][1]).toEqual(request);
});

it('does not offer an override for a hard conflict', async () => {
  mockFetch.mockResolvedValueOnce(Response.json({ code: 'DUPLICATE_PAYMENT' }, { status: 409 }));
  expect((await fetchWithWarning('/payments', request)).status).toBe(409);
  expect(mockFetch).toHaveBeenCalledTimes(1);
  expect(document.querySelector('dialog')).toBeNull();
});
