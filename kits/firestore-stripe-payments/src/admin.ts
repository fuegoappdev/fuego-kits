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

// The part of firebase-admin's namespaced API the extension used
// (`admin.firestore()`, `admin.auth()`), which firebase-admin 14 no longer
// has, over the default app. The extension's files import this module as
// `admin`, so their call sites stay as they were. The default app starts on
// the first call, never at module load.
import { type App, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

/** The default app by name: another function of the same codebase may have started a named app in this process. */
export function app(): App {
  return (
    getApps().find((a) => a.name === '[DEFAULT]') ?? initializeApp()
  );
}

export const firestore = () => getFirestore(app());

export const auth = () => getAuth(app());
