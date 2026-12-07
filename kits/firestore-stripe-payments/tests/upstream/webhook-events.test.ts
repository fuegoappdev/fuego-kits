// Ported from the extension's
// functions/__tests__/tests/unit/handlers/webhook-events.test.ts
// (Copyright 2020 Stripe, Inc., Apache-2.0): jest.mock → vi.mock;
// firebase-admin → the kit's src/admin; node-mocks-http → tests/helpers/http.
// The assertions are the extension's. In the extension (and in this port
// before its first fix) src/handlers/webhook-events.ts is a copy that is
// never deployed: this test is all that uses it.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as logs from '../../src/logs';
import { handleWebhookEvents } from '../../src/handlers/webhook-events';
import { fakeRequest, fakeResponse } from '../helpers/http';
import { stripe } from '../../src/config';

vi.mock('../../src/logs', () => ({
  startWebhookEventProcessing: vi.fn(),
  webhookHandlerError: vi.fn(),
  webhookHandlerSucceeded: vi.fn(),
  badWebhookSecret: vi.fn(),
}));

vi.mock('../../src/config', () => ({
  default: {
    stripeWebhookSecret: 'test-webhook-secret',
    customersCollectionPath: 'customers',
  },
  stripe: {
    webhooks: {
      constructEvent: vi.fn(),
    },
    paymentIntents: {
      retrieve: vi.fn(),
    },
  },
  getEventChannel: () => null,
}));

vi.mock('../../src/admin', () => ({
  app: vi.fn(),
  firestore: vi.fn(() => {
    throw new Error('Firestore operation failed');
  }),
}));

describe('Webhook Events Handler', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    vi.mocked(stripe.webhooks.constructEvent).mockReturnValue({
      id: 'evt_123',
      type: 'product.created',
      data: {
        object: { id: 'prod_123' },
      },
    } as any);
  });

  it('should return 500 status when webhook handler fails', async () => {
    const mockRequest = fakeRequest('', {
      'stripe-signature': 'test-signature',
    });
    mockRequest.rawBody = Buffer.from('test-body');

    const mockResponse = fakeResponse();

    await handleWebhookEvents(mockRequest as any, mockResponse as any);

    expect(logs.webhookHandlerError).toHaveBeenCalledWith(
      expect.any(Error),
      'evt_123',
      'product.created',
    );

    expect(mockResponse.statusCode).toBe(500);

    const responseData = JSON.parse(mockResponse._getData());
    expect(responseData).toEqual({
      error: 'Webhook handler failed. View function logs in Firebase.',
    });
  });
});
