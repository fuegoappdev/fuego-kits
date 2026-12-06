// Ported from the extension's
// functions/__tests__/tests/unit/handlers/checkout-session-create.test.ts
// (Copyright 2020 Stripe, Inc., Apache-2.0): jest.mock → vi.mock;
// firebase-admin → the kit's src/admin (firebase-admin 14 has no namespaced
// API). The assertions are the extension's.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as admin from '../../src/admin';
import { handleCheckoutSessionCreation } from '../../src/handlers/checkout-session-creation';
import { createCustomerRecord } from '../../src/utils';

// Mock Firebase Admin
vi.mock('../../src/admin', () => ({
  firestore: vi.fn(),
  auth: vi.fn(),
  app: vi.fn(),
}));

// Mock createCustomerRecord utility
vi.mock('../../src/utils', () => ({
  createCustomerRecord: vi.fn(),
}));

// Mock Stripe to prevent actual API calls
vi.mock('stripe', () => {
  return { default: vi.fn().mockImplementation(function () { return {}; }) };
});

vi.mock('firebase-functions', () => ({
  logger: { log: vi.fn(), error: vi.fn() },
}));

describe('Customer Record Creation Logic', () => {
  let mockAuth: any;
  let mockParentRef: any;
  let mockCreateCustomerRecord: any;

  beforeEach(() => {
    // Setup Auth mock
    mockAuth = {
      getUser: vi.fn(),
    };

    // Setup parent reference mock
    mockParentRef = {
      get: vi.fn(),
    };

    // Setup mocked functions
    mockCreateCustomerRecord = vi.mocked(createCustomerRecord);

    vi.mocked(admin.auth).mockReturnValue(mockAuth);

    vi.clearAllMocks();
  });

  it('should create new customer record when customer does not have stripeId', async () => {
    // Arrange
    const mockSnap = {
      ref: {
        parent: {
          parent: mockParentRef,
        },
        set: vi.fn().mockResolvedValue(undefined),
      },
      data: () => ({
        client: 'web',
        mode: 'subscription',
        success_url: 'https://example.com/success',
        cancel_url: 'https://example.com/cancel',
      }),
    };

    const mockContext = {
      params: { uid: 'user123', id: 'session123' },
    };

    // Mock existing customer without stripeId
    mockParentRef.get.mockResolvedValue({
      data: () => ({
        email: 'existing@example.com',
        // No stripeId field
      }),
    });

    // Mock auth user
    mockAuth.getUser.mockResolvedValue({
      uid: 'user123',
      email: 'user@example.com',
      phoneNumber: '+1234567890',
    });

    // Mock successful customer creation
    mockCreateCustomerRecord.mockResolvedValue({
      email: 'user@example.com',
      stripeId: 'cus_new123',
      stripeLink: 'https://dashboard.stripe.com/customers/cus_new123',
    });

    // Act
    await handleCheckoutSessionCreation(mockSnap as any, mockContext as any);

    // Assert
    expect(mockParentRef.get).toHaveBeenCalled();
    expect(mockAuth.getUser).toHaveBeenCalledWith('user123');
    expect(mockCreateCustomerRecord).toHaveBeenCalledWith({
      uid: 'user123',
      email: 'user@example.com',
      phone: '+1234567890',
    });
  });

  it('should write error to document when parent collection is missing', async () => {
    // Arrange
    const mockSetFn = vi.fn().mockResolvedValue(undefined);
    const mockSnap = {
      ref: {
        parent: null, // No parent
        set: mockSetFn,
      },
      data: () => ({
        client: 'web',
        mode: 'subscription',
        success_url: 'https://example.com/success',
        cancel_url: 'https://example.com/cancel',
      }),
    };

    const mockContext = {
      params: { uid: 'user123', id: 'session123' },
    };

    // Act
    await handleCheckoutSessionCreation(mockSnap as any, mockContext as any);

    // Assert
    expect(mockSetFn).toHaveBeenCalledWith(
      {
        error: {
          message: 'Invalid document reference, no parent collection found',
        },
      },
      { merge: true },
    );
  });
});
