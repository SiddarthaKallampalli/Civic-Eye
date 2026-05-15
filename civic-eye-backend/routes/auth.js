const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { MongoClient, ObjectId } = require('mongodb');
require('dotenv').config();

const router = express.Router();

let usersCollection, issuesCollection;
(async () => {
  try {
    const client = new MongoClient(process.env.MONGO_URI);
    await client.connect();
    const db = client.db('civicEyeDB');
    usersCollection = db.collection('users');
    issuesCollection = db.collection('issues'); 
    console.log(`✅ Connected to DB: ${client.db().databaseName}`);
  } catch (err) {
    console.error('❌ MongoDB connection error:', err);
  }
})();

const authMiddleware = (req, res, next) => {
  const cookieToken = req.cookies?.token;
  const headerToken = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.split(' ')[1]
    : undefined;
  const token = cookieToken || headerToken;
  if (!token) return res.status(401).json({ error: 'No token provided' });

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.user = decoded;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
};

router.post('/register', async (req, res) => {
  try {
    const { username, email, password } = req.body;

    if (!username || !email || !password) {
      return res.status(400).json({ error: 'Please provide username, email, and password' });
    }

    const existingUser = await usersCollection.findOne({ email });
    if (existingUser) {
      return res.status(400).json({ error: 'User already exists' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const newUser = {
      username,
      email,
      password: hashedPassword,
      role: 'user',
      createdAt: new Date(),
    };

    const result = await usersCollection.insertOne(newUser);
    return res.status(201).json({
      message: 'User registered successfully',
      userId: result.insertedId,
    });
  } catch (err) {
    console.error('❌ Register error:', err);
    return res.status(500).json({ error: 'Server error while registering' });
  }
});
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: 'Please provide email and password' });
    }

    const user = await usersCollection.findOne({ email });
    if (!user) {
      return res.status(400).json({ error: 'User not found' });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(400).json({ error: 'Invalid credentials' });
    }

    const payload = { userId: user._id, email: user.email, role: user.role || 'user' };
    const token = jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: '1h' });

    const isProd = process.env.NODE_ENV === 'production';
    res.cookie('token', token, {
      httpOnly: true,
      secure: isProd ? true : false,
      sameSite: 'none',
      maxAge: 60 * 60 * 1000,
    });

    return res.json({
      message: 'Login successful',
      token,
      user: { id: user._id, username: user.username, email: user.email, role: user.role || 'user' },
    });
  } catch (err) {
    console.error('❌ Login error:', err);
    return res.status(500).json({ error: 'Server error while logging in' });
  }
});
 
router.get('/me', authMiddleware, async (req, res) => {
  try {
    const user = await usersCollection.findOne(
      { _id: new ObjectId(req.user.userId) },
      { projection: { password: 0 } }
    );

    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json(user);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error fetching user data' });
  }
});


router.post('/logout', (req, res) => {
  const isProd = process.env.NODE_ENV === 'production';
  res.clearCookie('token', {
    httpOnly: true,
    secure: isProd ? true : false,
    sameSite: 'none',
  });
  res.json({ message: 'Logged out' });
});

router.get('/debug', authMiddleware, async (req, res) => {
  try {
    const user = await usersCollection.findOne(
      { _id: new ObjectId(req.user.userId) },
      { projection: { password: 0 } }
    );
    res.json({ decoded: req.user, user });
  } catch (err) {
    console.error('❌ Auth debug error:', err);
    res.status(500).json({ error: 'Auth debug failed' });
  }
});

router.get('/user/count', authMiddleware, async (req, res) => {
  try {
    const userId = req.user.userId;
    const count = await issuesCollection.countDocuments({ userId });
    res.json({ count });
  } catch (error) {
    console.error('❌ Error getting issue count:', error);
    res.status(500).json({ error: 'Failed to get issue count' });
  }
});

module.exports = router;
