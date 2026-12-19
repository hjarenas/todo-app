// Only the Firebase pieces the app uses, bundled into public/vendor/firebase.js by `npm run build`.
export { initializeApp } from 'firebase/app';
export {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult,
  onAuthStateChanged, signOut, connectAuthEmulator, signInWithCredential
} from 'firebase/auth';
export {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager, connectFirestoreEmulator,
  doc, collection, setDoc, updateDoc, deleteDoc, onSnapshot, serverTimestamp, terminate, clearIndexedDbPersistence
} from 'firebase/firestore';
