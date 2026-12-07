// Firebase web uygulaması ayarları (gizli değildir; güvenliği firestore.rules sağlar)
export const firebaseConfig = {
  apiKey: "AIzaSyDObFERxZYqNl4b4v10j5HTGGwuEKUMX4Y",
  authDomain: "kupon-defteri-9da8c.firebaseapp.com",
  projectId: "kupon-defteri-9da8c",
  storageBucket: "kupon-defteri-9da8c.firebasestorage.app",
  messagingSenderId: "939310109526",
  appId: "1:939310109526:web:e968cceea459558c08bcf7"
};

// Fotoğraftan kupon okuma sunucusunun adresi (Cloudflare Worker). Boşsa fotoğraf düğmesi görünmez.
export const readerUrl = "https://restless-meadow-ce44kuponokuyucu.mustafaalper-aa.workers.dev";
