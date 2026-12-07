/*
 * Copyright 2026 Fuego
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *    https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// The package's "./lib" export: the plain functions and the document types,
// with no side effect on import (no params, no Admin SDK, no Stripe client).
// The six handlers stay in src/handlers/, laid out as in the extension: they
// use the kit's params, Admin SDK and Stripe client, so they are not here.

export {
  ALLOWED_LINE_ITEM_KEYS,
  type CheckoutFields,
  type CheckoutLimits,
  checkCheckoutFields,
  checkCheckoutPrices,
  namedPrices,
} from './checkout-fields';
export type {
  CustomerData,
  Price,
  Product,
  Subscription,
  TaxRate,
} from './interfaces';
