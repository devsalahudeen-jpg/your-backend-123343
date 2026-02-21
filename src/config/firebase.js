const admin = require('firebase-admin');
const serviceAccount = require('../../firebase-service-account.json'); // relative path

// Initialize Firebase Admin
admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
});

const db = admin.firestore();

console.log('✅ Firebase Admin initialized successfully');

// Optional: test Firestore connection
db.collection('_test')
  .doc('_test')
  .set({ timestamp: new Date() })
  .then(() => {
    console.log('✅ Firestore connected and verified');
    return db.collection('_test').doc('_test').delete();
  })
  .catch((err) => {
    console.error('⚠️ Firestore connection warning:', err.message);
  });

module.exports = { admin, db };