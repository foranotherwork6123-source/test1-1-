import { initializeApp } from "firebase/app";
import { getAuth } from "firebase/auth";

const firebaseConfig = {
  apiKey: "AIzaSyCitl7XKiQe4h2UijfjOhmUW_VCYqJtu40",
  authDomain: "auto-sentinel-ea0d5.firebaseapp.com",
  projectId: "auto-sentinel-ea0d5",
  storageBucket: "auto-sentinel-ea0d5.firebasestorage.app",
  messagingSenderId: "845318796085",
  appId: "1:845318796085:web:c20528d427b5b7e79b527c"
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
