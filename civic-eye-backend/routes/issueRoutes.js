const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const Issue = require('../models/Issue');
const authMiddleware = require('../middleware/authMiddleware');

// Configure multer for file uploads
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, 'uploads/'); // Make sure this folder exists
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    const ext = path.extname(file.originalname);
    cb(null, `${file.fieldname}-${uniqueSuffix}${ext}`);
  }
});

const upload = multer({ storage });

// POST /issues - Report a new civic issue (Protected + Image upload)
router.post('/', authMiddleware, upload.single('image'), async (req, res) => {
  try {
    console.log('📦 Body:', req.body);
    console.log('🖼️ File:', req.file);

    const { title, description, location } = req.body;
    const userId = req.user.userId;

    const issueData = {
      title,
      description,
      location,
      userId,
    };

    if (req.file) {
      issueData.imagePath = req.file.path;
    }

    const newIssue = new Issue(issueData);
    const savedIssue = await newIssue.save();

    res.status(201).json({ message: 'Issue reported successfully', data: savedIssue });
  } catch (error) {
    console.error('❌ Error reporting issue:', error);
    res.status(500).json({ error: 'Failed to report issue' });
  }
});


// GET /issues - Fetch all civic issues (Public)
router.get('/', async (req, res) => {
  try {
    const issues = await Issue.find().sort({ createdAt: -1 });
    res.json(issues);
  } catch (error) {
    console.error('❌ Error fetching issues:', error);
    res.status(500).json({ error: 'Failed to fetch issues' });
  }
});

// PATCH /issues/:id - Update an issue (Protected)
router.patch('/:id', authMiddleware, async (req, res) => {
  try {
    const updated = await Issue.findByIdAndUpdate(req.params.id, req.body, { new: true });

    if (!updated) {
      return res.status(404).json({ error: 'Issue not found' });
    }

    res.json({ message: 'Issue updated successfully', data: updated });
  } catch (error) {
    console.error('❌ Error updating issue:', error);
    res.status(500).json({ error: 'Failed to update issue' });
  }
});

// DELETE /issues/:id - Delete an issue (Protected)
router.delete('/:id', authMiddleware, async (req, res) => {
  try {
    const deleted = await Issue.findByIdAndDelete(req.params.id);

    if (!deleted) {
      return res.status(404).json({ error: 'Issue not found' });
    }

    res.json({ message: 'Issue deleted successfully' });
  } catch (error) {
    console.error('❌ Error deleting issue:', error);
    res.status(500).json({ error: 'Failed to delete issue' });
  }
});

// GET /issues/user/:userId - Get all issues reported by a specific user
router.get('/user/:userId', authMiddleware, async (req, res) => {
  try {
    const { userId } = req.params;
    const userIssues = await Issue.find({ userId }).sort({ createdAt: -1 });
    res.json(userIssues);
  } catch (error) {
    console.error('❌ Error fetching user issues:', error);
    res.status(500).json({ error: 'Failed to fetch user issues' });
  }
});
// Get issue count for logged-in user
router.get('/user/count', authMiddleware, async (req, res) => {
  try {
    const userId = req.user.userId; // Get logged-in user's ID
    const count = await Issue.countDocuments({ userId }); // Count issues only for this user
    res.json({ count });
  } catch (error) {
    console.error('❌ Error getting issue count:', error);
    res.status(500).json({ error: 'Failed to get issue count' });
  }
});


module.exports = router;
