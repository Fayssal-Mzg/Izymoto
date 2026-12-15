"use client";

import { auth, db } from "@/lib/firebaseConfig";
import {
  onAuthStateChanged,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  GoogleAuthProvider,
  OAuthProvider,
  signInWithPopup,
  User,
  updateProfile,
} from "firebase/auth";
import { doc, setDoc, getDoc, serverTimestamp } from "firebase/firestore";
import { createDriverAccount } from "@/lib/firebase/drivers";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  ReactNode,
} from "react";

// Define the structure of reservation details
interface ReservationDetails {
  depart: string;
  arrivee: string;
  distance: number | null;
  duree: number | null;
  prix: number | null;
  // Coordonnées de l'itinéraire (lot 0.3) : transmises au serveur pour vérifier la distance.
  originLat?: number;
  originLng?: number;
  destLat?: number;
  destLng?: number;
}

export type UserRole = "client" | "driver" | "admin";

interface AuthContextType {
  user: User | null;
  loading: boolean;
  reservationDetails: ReservationDetails | null;
  signUp: (email: string, password: string) => Promise<void>;
  signUpAsDriver: (email: string, password: string) => Promise<User>;
  logIn: (email: string, password: string) => Promise<void>;
  logOut: () => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  signInWithApple: () => Promise<void>;
  setReservationDetails: (details: ReservationDetails) => void;
  clearReservationDetails: () => void;
  updatePhoneNumber: (phoneNumber: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({} as AuthContextType);

export const AuthProvider = ({ children }: { children: ReactNode }) => {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [reservationDetails, setReservationDetailsState] =
    useState<ReservationDetails | null>(null);

  // Load reservation details from localStorage on initial load
  useEffect(() => {
    const storedReservation = localStorage.getItem("pendingReservation");
    if (storedReservation) {
      setReservationDetailsState(JSON.parse(storedReservation));
    }
  }, []);

  // Save reservation details to localStorage whenever they change
  const setReservationDetails = (details: ReservationDetails) => {
    setReservationDetailsState(details);
    localStorage.setItem("pendingReservation", JSON.stringify(details));
  };

  // Clear reservation details
  const clearReservationDetails = () => {
    setReservationDetailsState(null);
    localStorage.removeItem("pendingReservation");
  };

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
      setUser(currentUser);
      setLoading(false);
    });

    return () => unsubscribe();
  }, []);

  const signUp = async (email: string, password: string) => {
    const userCredential = await createUserWithEmailAndPassword(
      auth,
      email,
      password
    );
    const newUser = userCredential.user;

    // Create user document in Firestore
    await setDoc(doc(db, "users", newUser.uid), {
      uid: newUser.uid,
      email: newUser.email,
      role: "client",
      createdAt: serverTimestamp(),
      lastLogin: serverTimestamp(),
      isAdmin: false,
      ...(reservationDetails ? { pendingReservation: reservationDetails } : {}),
    });
  };

  // Inscription chauffeur : crée l'utilisateur Firebase Auth + marque le rôle
  // "driver" sur users/{uid} et crée la fiche drivers/{uid} "pending" dans le même
  // lot (exigé par les règles) ; le wizard la complète ensuite (étapes infos + docs).
  const signUpAsDriver = async (
    email: string,
    password: string
  ): Promise<User> => {
    const userCredential = await createUserWithEmailAndPassword(
      auth,
      email,
      password
    );
    const newUser = userCredential.user;

    await createDriverAccount(newUser.uid, newUser.email ?? email, {
      uid: newUser.uid,
      email: newUser.email,
      createdAt: serverTimestamp(),
      lastLogin: serverTimestamp(),
      isAdmin: false,
    });

    return newUser;
  };

  const logIn = async (email: string, password: string) => {
    const userCredential = await signInWithEmailAndPassword(
      auth,
      email,
      password
    );
    const user = userCredential.user;

    // Check if user has a document in Firestore
    const userDoc = await getDoc(doc(db, "users", user.uid));

    if (!userDoc.exists()) {
      // Create profile if it doesn't exist
      await setDoc(doc(db, "users", user.uid), {
        uid: user.uid,
        email: user.email,
        role: "client",
        createdAt: serverTimestamp(),
        lastLogin: serverTimestamp(),
        isAdmin: false,
        ...(reservationDetails
          ? { pendingReservation: reservationDetails }
          : {}),
      });
    } else {
      // Update last login and potentially add pending reservation
      await setDoc(
        doc(db, "users", user.uid),
        {
          lastLogin: serverTimestamp(),
          ...(reservationDetails
            ? { pendingReservation: reservationDetails }
            : {}),
        },
        { merge: true }
      );
    }
  };

  const signInWithGoogle = async () => {
    const provider = new GoogleAuthProvider();
    const userCredential = await signInWithPopup(auth, provider);
    const user = userCredential.user;

    // Check if user has a document in Firestore
    const userDoc = await getDoc(doc(db, "users", user.uid));

    if (!userDoc.exists()) {
      // Create profile for Google user
      await setDoc(doc(db, "users", user.uid), {
        uid: user.uid,
        email: user.email,
        displayName: user.displayName || null,
        photoURL: user.photoURL,
        role: "client",
        createdAt: serverTimestamp(),
        lastLogin: serverTimestamp(),
        isAdmin: false,
        ...(reservationDetails
          ? { pendingReservation: reservationDetails }
          : {}),
      });
    } else {
      // Update last login and potentially add pending reservation
      await setDoc(
        doc(db, "users", user.uid),
        {
          lastLogin: serverTimestamp(),
          photoURL: user.photoURL,
          ...(reservationDetails
            ? { pendingReservation: reservationDetails }
            : {}),
        },
        { merge: true }
      );
    }
  };

  // Apple ne transmet le nom qu'à la première connexion : on n'enregistre que ce que
  // Firebase expose (displayName), sans rien inventer. Même profil que Google (rôle client).
  const signInWithApple = async () => {
    const provider = new OAuthProvider("apple.com");
    provider.addScope("email");
    provider.addScope("name");
    const userCredential = await signInWithPopup(auth, provider);
    const user = userCredential.user;

    const userDoc = await getDoc(doc(db, "users", user.uid));

    if (!userDoc.exists()) {
      await setDoc(doc(db, "users", user.uid), {
        uid: user.uid,
        email: user.email,
        displayName: user.displayName || null,
        photoURL: user.photoURL,
        role: "client",
        createdAt: serverTimestamp(),
        lastLogin: serverTimestamp(),
        isAdmin: false,
        ...(reservationDetails
          ? { pendingReservation: reservationDetails }
          : {}),
      });
    } else {
      await setDoc(
        doc(db, "users", user.uid),
        {
          lastLogin: serverTimestamp(),
          ...(reservationDetails
            ? { pendingReservation: reservationDetails }
            : {}),
        },
        { merge: true }
      );
    }
  };

  const logOut = async () => {
    await signOut(auth);
  };

  const updatePhoneNumber = async (phoneNumber: string) => {
    if (user) {
      try {
        // Mettre à jour le document Firestore
        await setDoc(
          doc(db, "users", user.uid),
          { phoneNumber },
          { merge: true }
        );
      } catch (error) {
        console.error(
          "Erreur lors de la mise à jour du numéro de téléphone:",
          error
        );
        throw error;
      }
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        reservationDetails,
        signUp,
        signUpAsDriver,
        logIn,
        logOut,
        signInWithGoogle,
        signInWithApple,
        setReservationDetails,
        clearReservationDetails,
        updatePhoneNumber,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
