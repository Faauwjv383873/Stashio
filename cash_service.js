import { initializeApp } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js";
import { 
    getFirestore, collection, doc, runTransaction, 
    query, where, getDocs, serverTimestamp, 
    onSnapshot, getDoc 
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyBeAEsuacInlrQx05C1uDtqL0DeFzRojMY",
  authDomain: "stashio-6b332.firebaseapp.com",
  databaseURL: "https://stashio-6b332-default-rtdb.firebaseio.com",
  projectId: "stashio-6b332",
  storageBucket: "stashio-6b332.firebasestorage.app",
  messagingSenderId: "210525763748",
  appId: "1:210525763748:web:372466a48071cb53fc4e31",
  measurementId: "G-LC6B8X27JD"
};

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

const TX_COL = "cash_transactions";
const SETTINGS_COL = "cash_settings";
const RECYCLE_COL = "recycle_bin";

export const CashService = {
    
    // ১. লাইভ ব্যালেন্স
    listenToBalance(shopId, callback) {
        return onSnapshot(doc(db, SETTINGS_COL, shopId), (doc) => {
            callback(doc.exists() ? (doc.data().current_balance || 0) : 0);
        });
    },

    // ২. নতুন ট্রানজেকশন
    async addTransaction(shopId, type, source, amount, note) {
        const valAmount = Number(amount);
        if (valAmount <= 0) throw new Error("Invalid amount");

        const settingsRef = doc(db, SETTINGS_COL, shopId);
        const newTxRef = doc(collection(db, TX_COL));

        try {
            await runTransaction(db, async (transaction) => {
                const settingsDoc = await transaction.get(settingsRef);
                const currentBal = settingsDoc.exists() ? (settingsDoc.data().current_balance || 0) : 0;
                const newBal = type === 'cash_in' ? currentBal + valAmount : currentBal - valAmount;

                transaction.set(settingsRef, { current_balance: newBal }, { merge: true });
                transaction.set(newTxRef, {
                    shop_id: shopId,
                    type: type, 
                    source: source,
                    amount: valAmount,
                    note: note,
                    created_at: serverTimestamp() // সার্ভার টাইমস্ট্যাম্প
                });
            });
        } catch (e) {
            console.error("Add Transaction Error:", e);
            throw e;
        }
    },

    // ৩. সফট ডিলিট (FIXED: Fetch full data first)
    async softDeleteTransaction(shopId, txId) {
        const txRef = doc(db, TX_COL, txId);
        const settingsRef = doc(db, SETTINGS_COL, shopId);
        const recycleRef = doc(db, RECYCLE_COL, txId);

        await runTransaction(db, async (transaction) => {
            // আগে সম্পূর্ণ ডাটা লোড করি (যাতে created_at মিস না হয়)
            const txDoc = await transaction.get(txRef);
            if (!txDoc.exists()) throw "Transaction not found!";
            
            const txData = txDoc.data(); // এখানে আসল created_at আছে
            const settingsDoc = await transaction.get(settingsRef);
            let currentBal = settingsDoc.exists() ? (settingsDoc.data().current_balance || 0) : 0;
            const amount = Number(txData.amount);

            // ব্যালেন্স রিভার্স
            if (txData.type === 'cash_in') {
                currentBal -= amount; 
            } else {
                currentBal += amount;
            }

            // রিসাইকেল বিনের জন্য ডাটা প্রস্তুত
            const now = Date.now();
            const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;

            const deletedData = {
                ...txData, // সম্পূর্ণ ডাটা কপি (Timestamp সহ)
                original_path: TX_COL + "/" + txId,
                collection_name: TX_COL,
                deleted_at: now,
                auto_delete_at: now + thirtyDaysMs,
                is_deleted: true
            };

            // ডাটাবেস আপডেট
            transaction.update(settingsRef, { current_balance: currentBal });
            transaction.set(recycleRef, deletedData);
            transaction.delete(txRef);
        });
    },

    // ৪. ট্রানজেকশন লোড (FIXED: Handle missing dates)
    async getTransactions(shopId, filterType, customStart = null, customEnd = null) {
        const q = query(collection(db, TX_COL), where("shop_id", "==", shopId));
        const snapshot = await getDocs(q);
        
        let transactions = snapshot.docs.map(doc => {
            const data = doc.data();
            
            // রিস্টোর করা ডাটায় যদি created_at না থাকে, তবে বর্তমান সময় ধরে নেব
            let dateObj;
            if (data.created_at && typeof data.created_at.toDate === 'function') {
                dateObj = data.created_at.toDate();
            } else if (data.created_at) {
                dateObj = new Date(data.created_at); // যদি স্ট্রিং হিসেবে থাকে
            } else {
                dateObj = new Date(); // তারিখ না থাকলে আজকের তারিখ
            }

            return { 
                id: doc.id, 
                ...data,
                dateObj: dateObj
            };
        });

        // সর্টিং (নতুন আগে)
        transactions.sort((a, b) => b.dateObj - a.dateObj);

        // ফিল্টারিং
        let startDate = new Date();
        let endDate = new Date();
        startDate.setHours(0,0,0,0);
        endDate.setHours(23,59,59,999);

        if (filterType === 'all') return transactions;

        if (filterType === 'month') startDate.setDate(1);
        else if (filterType === 'year') startDate.setMonth(0, 1);
        else if (filterType === 'custom' && customStart && customEnd) {
            startDate = new Date(customStart); startDate.setHours(0,0,0,0);
            endDate = new Date(customEnd); endDate.setHours(23,59,59,999);
        }

        return transactions.filter(tx => tx.dateObj >= startDate && tx.dateObj <= endDate);
    }
};
