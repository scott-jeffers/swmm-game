// Shared Firebase setup (copied from Scotts-Game-Room / Nightly Table; same Firebase project).
// This config is public by design; database.rules.json is what protects the data.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, signInAnonymously, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getDatabase } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

export * from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

const firebaseConfig = {
  apiKey: "AIzaSyA4F7dmiyUhxAtwLt6db5P0YjvMT6zfoDs",
  authDomain: "scotts-game-room.firebaseapp.com",
  databaseURL: "https://scotts-game-room-default-rtdb.firebaseio.com",
  projectId: "scotts-game-room",
  storageBucket: "scotts-game-room.firebasestorage.app",
  messagingSenderId: "121330536306",
  appId: "1:121330536306:web:05efa998697567937f57eb",
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getDatabase(app);

let userPromise = null;
/** Resolves to the signed-in anonymous Firebase user (creates one the first time). */
export function getUser() {
  if (!userPromise) {
    userPromise = new Promise((resolve, reject) => {
      let tried = false;
      const stop = onAuthStateChanged(auth, (user) => {
        if (user) { stop(); resolve(user); return; }
        if (!tried) { tried = true; signInAnonymously(auth).catch((e) => { stop(); reject(e); }); }
      });
    });
  }
  return userPromise;
}
