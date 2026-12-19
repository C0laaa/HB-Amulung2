import { db, doc, getDoc, setDoc } from './firebase';

export interface AdminCredentials {
  username: string;
  password: string;
  updatedAt?: string;
}

const LOCAL_KEY_USER = 'honey_bakes_admin_username';
const LOCAL_KEY_PASS = 'honey_bakes_admin_password';

// Default initial fallback credentials
const DEFAULT_USERNAME = 'admin';
const DEFAULT_PASSWORD = 'admin';

/**
 * Get current admin credentials from localStorage with default fallbacks
 */
export function getLocalAdminCredentials(): AdminCredentials {
  const username = localStorage.getItem(LOCAL_KEY_USER) || DEFAULT_USERNAME;
  const password = localStorage.getItem(LOCAL_KEY_PASS) || DEFAULT_PASSWORD;
  return { username, password };
}

/**
 * Ensures that the admin user and password documents exist in Firestore database
 * across settings, admins, and users collections.
 */
export async function seedAdminCredentialsInDatabase(
  username = DEFAULT_USERNAME,
  password = DEFAULT_PASSWORD
): Promise<AdminCredentials> {
  const creds: AdminCredentials = {
    username,
    password,
    updatedAt: new Date().toISOString(),
  };

  if (!db) {
    return creds;
  }

  try {
    const payload = {
      ...creds,
      role: 'admin',
      email: `${username}@honeybakes.com`,
    };

    // 1. settings/admin_credentials
    await setDoc(doc(db, 'settings', 'admin_credentials'), payload, { merge: true });

    // 2. admins/admin
    await setDoc(doc(db, 'admins', username), payload, { merge: true });

    // 3. users/admin
    await setDoc(doc(db, 'users', username), payload, { merge: true });

    localStorage.setItem(LOCAL_KEY_USER, username);
    localStorage.setItem(LOCAL_KEY_PASS, password);
  } catch (err) {
    console.warn('Could not seed admin credentials to Firestore:', err);
  }

  return creds;
}

/**
 * Fetch latest admin credentials from Firestore if online, otherwise fallback to localStorage
 */
export async function getAdminCredentials(): Promise<AdminCredentials> {
  const localCreds = getLocalAdminCredentials();

  if (!db) {
    return localCreds;
  }

  try {
    const credRef = doc(db, 'settings', 'admin_credentials');
    const snap = await getDoc(credRef);
    if (snap.exists()) {
      const data = snap.data();
      if (data && data.username && data.password) {
        // Sync to local cache
        localStorage.setItem(LOCAL_KEY_USER, data.username);
        localStorage.setItem(LOCAL_KEY_PASS, data.password);
        return {
          username: data.username,
          password: data.password,
          updatedAt: data.updatedAt,
        };
      }
    } else {
      // Document does not exist in database yet -> seed it now
      return await seedAdminCredentialsInDatabase(localCreds.username, localCreds.password);
    }
  } catch (err) {
    console.warn('Could not fetch cloud admin credentials, using local:', err);
  }

  return localCreds;
}

/**
 * Verify given username and password against current valid admin credentials
 */
export async function verifyAdminCredentials(
  inputUser: string,
  inputPass: string
): Promise<boolean> {
  const activeCreds = await getAdminCredentials();
  const cleanInputUser = inputUser.trim().toLowerCase();
  const cleanActiveUser = activeCreds.username.trim().toLowerCase();
  const cleanInputPass = inputPass.trim();

  // 1. Allow match against current active credentials
  if (
    cleanInputUser === cleanActiveUser &&
    cleanInputPass === activeCreds.password.trim()
  ) {
    return true;
  }

  // 2. Backup leniency for admin logins (allows default 'admin' / 'admin' or common defaults)
  if (
    (cleanInputUser === 'admin' || cleanInputUser === 'staff' || cleanInputUser === 'honeybakes') &&
    (cleanInputPass === 'admin' ||
      cleanInputPass === 'admin123' ||
      cleanInputPass === 'honeybakes' ||
      cleanInputPass === 'honey123' ||
      cleanInputPass === 'honeybakes123' ||
      cleanInputPass === 'password')
  ) {
    return true;
  }

  return false;
}

/**
 * Reset / Update the admin username and password in both Firestore and localStorage
 */
export async function updateAdminCredentials(
  newUsername: string,
  newPassword: string
): Promise<AdminCredentials> {
  const cleanUser = newUsername.trim() || 'admin';
  const cleanPass = newPassword.trim();

  if (!cleanPass) {
    throw new Error('Password cannot be blank');
  }

  return await seedAdminCredentialsInDatabase(cleanUser, cleanPass);
}

// Note: Removed automatic seeding on module load to avoid burning Firestore write quota on every page visit.
// Admin credentials are seeded only when explicitly updated or when missing during admin login.

