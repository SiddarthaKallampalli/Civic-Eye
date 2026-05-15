const { MongoClient } = require('mongodb');
require('dotenv').config();

let db;

async function connectDB() {
  const client = new MongoClient(process.env.MONGO_URI, {
    useNewUrlParser: true,
    useUnifiedTopology: true
  });

  await client.connect();
  console.log('✅ MongoDB connected');
  db = client.db('civicEyeDB'); 
  return db;
}

function getDB() {
  if (!db) throw new Error('❌ Database not initialized. Call connectDB first.');
  return db;
}

module.exports = { connectDB, getDB };
