const express = require('express');
const cors = require('cors');
const path = require('path');
const multer = require('multer');
const fs = require('fs');
const { ObjectId, MongoClient } = require('mongodb');
const authMiddleware = require('./middleware/authMiddleware');
const authRoutes = require('./routes/auth');
const cookieParser = require('cookie-parser');
const nodemailer = require('nodemailer');
const twilio = require('twilio');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 5000;

// Middleware
app.use(cors({
  origin: 'http://localhost:3000',
  credentials: true,
  methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));
app.use(express.json());
app.use(cookieParser());
app.use('/uploads', express.static('uploads'));

// File upload configuration
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, 'uploads/');
  },
  filename: (req, file, cb) => {
    cb(null, Date.now() + '-' + Math.round(Math.random() * 1E9) + path.extname(file.originalname));
  }
});
const upload = multer({ storage });

// MongoDB connection
let db, issuesCollection, usersCollection;

async function connectDB() {
  try {
    const client = new MongoClient(process.env.MONGO_URI || 'mongodb://localhost:27017/civicEyeDB');
    await client.connect();
    db = client.db('civicEyeDB');
    issuesCollection = db.collection('issues');
    usersCollection = db.collection('users');
    console.log('✅ Connected to MongoDB');
  } catch (err) {
    console.error('❌ MongoDB connection failed:', err);
    throw err;
  }
}

// Admin middleware
const requireAdmin = (req, res, next) => {
  if (req.user && req.user.role === 'admin') {
    next();
  } else {
    res.status(403).json({ error: 'Admin access required' });
  }
};

// Routes
app.use('/auth', authRoutes);

// Public: get all issues
app.get('/issues', async (req, res) => {
  try {
    const issues = await issuesCollection.find({}).toArray();
    res.json(issues);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch issues' });
  }
});
app.post('/issues', authMiddleware, upload.single('image'), async (req, res) => {
  try {
    const { title, description, location } = req.body;
    const image = req.file ? `/uploads/${req.file.filename}` : null;
    
    const issue = {
      title,
      description,
      location,
      image,
      userId: req.user.userId,
      status: 'Pending',
      createdAt: new Date(),
      updatedAt: new Date()
    };
    
    const result = await issuesCollection.insertOne(issue);
    res.status(201).json({ message: 'Issue created', data: { ...issue, _id: result.insertedId } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to create issue' });
  }
});

// Protected: get user's issues
app.get('/issues/user', authMiddleware, async (req, res) => {
  try {
    const issues = await issuesCollection.find({ userId: req.user.userId }).toArray();
    res.json(issues);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch user issues' });
  }
});

// Protected: update issue status
app.patch('/issues/:id', authMiddleware, async (req, res) => {
  try {
    const id = req.params.id;
    const { status } = req.body;
    
    const result = await issuesCollection.findOneAndUpdate(
      { _id: new ObjectId(id), userId: req.user.userId },
      { $set: { status, updatedAt: new Date() } },
      { returnDocument: 'after' }
    );
    
    if (!result.value) return res.status(404).json({ error: 'Issue not found' });
    res.json({ message: 'Issue updated', data: result.value });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to update issue' });
  }
});

// Admin-only: get all issues
app.get('/admin/issues', authMiddleware, requireAdmin, async (req, res) => {
  try {
    const issues = await issuesCollection.find({}).toArray();
    res.json(issues);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch issues' });
  }
});

// Admin-only: get issue statistics
app.get('/admin/issue-stats', authMiddleware, requireAdmin, async (req, res) => {
  try {
    const total = await issuesCollection.countDocuments();
    const assigned = await issuesCollection.countDocuments({ assignedTo: { $exists: true, $ne: null } });
    const resolved = await issuesCollection.countDocuments({ status: 'Resolved' });
    const pending = await issuesCollection.countDocuments({ status: 'Pending' });
    
    res.json({ total, assigned, resolved, pending });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch issue stats' });
  }
});

// Admin-only: assign issue to a department
app.patch('/admin/issues/:id/assign', authMiddleware, requireAdmin, async (req, res) => {
  try {
    const id = req.params.id;
    const { department, autoAssign } = req.body;
    
    // Get the issue first
    const issue = await issuesCollection.findOne({ _id: new ObjectId(id) });
    if (!issue) return res.status(404).json({ error: 'Issue not found' });

    let assignedDepartment = department;
    
    // Auto-assign based on issue type and location if requested
    if (autoAssign) {
      assignedDepartment = await getNearestDepartment(issue);
    }
    
    if (!assignedDepartment || typeof assignedDepartment !== 'string') {
      return res.status(400).json({ error: 'Department is required' });
    }

    const result = await issuesCollection.findOneAndUpdate(
      { _id: new ObjectId(id) },
      { $set: { assignedTo: assignedDepartment, status: 'Assigned', updatedAt: new Date() } },
      { returnDocument: 'after' }
    );

    if (!result.value) return res.status(404).json({ error: 'Issue not found' });
    
    // Send notifications to department
    let whatsappSent = false;
    let smsSent = false;
    
    try {
      whatsappSent = await sendDepartmentWhatsApp(result.value, assignedDepartment);
    } catch (whatsappErr) {
      console.warn('Failed to send WhatsApp:', whatsappErr.message);
    }
    
    try {
      // Only attempt SMS if an SMS-capable number is configured
      if (process.env.TWILIO_PHONE_NUMBER) {
        smsSent = await sendDepartmentSMS(result.value, assignedDepartment);
      }
    } catch (smsErr) {
      console.warn('Failed to send SMS:', smsErr.message);
    }
    
    res.json({ 
      message: 'Issue assigned successfully', 
      data: result.value,
      notifications: {
        whatsappSent,
        smsSent
      }
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to assign issue' });
  }
});

// Admin-only: assignment breakdown per department
app.get('/admin/assignment-stats', authMiddleware, requireAdmin, async (req, res) => {
  try {
    const pipeline = [
      { $match: { assignedTo: { $exists: true, $ne: null } } },
      { $group: { _id: '$assignedTo', count: { $sum: 1 } } },
      { $sort: { count: -1 } }
    ];
    
    const breakdown = await issuesCollection.aggregate(pipeline).toArray();
    res.json(breakdown.map(item => ({ department: item._id, count: item.count })));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch assignment stats' });
  }
});

// Protected: delete issue
app.delete('/issues/:id', authMiddleware, async (req, res) => {
  try {
    const id = req.params.id;
    const result = await issuesCollection.findOneAndDelete({ _id: new ObjectId(id), userId: req.user.userId });
    
    if (!result.value) return res.status(404).json({ error: 'Issue not found' });
    
    // Delete associated image file
    if (result.value.image) {
      const imagePath = path.join(__dirname, result.value.image);
      if (fs.existsSync(imagePath)) {
        fs.unlinkSync(imagePath);
      }
    }
    
    res.json({ message: 'Issue deleted' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to delete issue' });
  }
});

// Smart department assignment based on issue type and location
async function getNearestDepartment(issue) {
  const { title, description, location } = issue;
  const issueText = `${title} ${description}`.toLowerCase();
  
  // Department mapping based on issue keywords
  const departmentMap = {
    'garbage': 'Municipality Department',
    'waste': 'Municipality Department',
    'trash': 'Municipality Department',
    'street light': 'Electricity Department',
    'light': 'Electricity Department',
    'power': 'Electricity Department',
    'water': 'Water Board',
    'supply': 'Water Board',
    'pipeline': 'Water Board',
    'road': 'Roads & Transport',
    'pothole': 'Roads & Transport',
    'traffic': 'Roads & Transport',
    'park': 'Parks & Sanitation',
    'tree': 'Parks & Sanitation',
    'sanitation': 'Parks & Sanitation'
  };
  
  // Find matching department
  for (const [keyword, department] of Object.entries(departmentMap)) {
    if (issueText.includes(keyword)) {
      return department;
    }
  }
  
  // Default to Municipality for general civic issues
  return 'Municipality Department';
}

// Email notification system
async function sendDepartmentEmail(issue, department) {
  // Email configuration (you can use Gmail, Outlook, or any SMTP service)
  const transporter = nodemailer.createTransporter({
    service: 'gmail', // Change to your email service
    auth: {
      user: process.env.EMAIL_USER || 'your-email@gmail.com',
      pass: process.env.EMAIL_PASS || 'your-app-password'
    }
  });

  const priority = getIssuePriority(issue);

  const mailOptions = {
    from: process.env.EMAIL_USER || 'your-email@gmail.com',
    to: getDepartmentEmail(department),
    subject: `New Issue Assigned: ${issue.title} - ${priority}`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <div style="background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; padding: 20px; text-align: center;">
          <h1 style="margin: 0;">Civic Eye - Issue Assignment</h1>
        </div>
        
        <div style="padding: 20px; background: #f8f9fa;">
          <h2 style="color: #333; margin-top: 0;">Issue Details</h2>
          
          <div style="background: white; padding: 15px; border-radius: 8px; margin-bottom: 15px;">
            <h3 style="color: #667eea; margin-top: 0;">${issue.title}</h3>
            <p style="color: #666; line-height: 1.6;">${issue.description}</p>
            <p style="color: #333; font-weight: bold; margin: 10px 0;">Priority: ${priority}</p>
          </div>
          
          <div style="background: white; padding: 15px; border-radius: 8px; margin-bottom: 15px;">
            <h4 style="color: #333; margin-top: 0;">Location</h4>
            <p style="color: #666;">${issue.location}</p>
          </div>
          
          <div style="background: white; padding: 15px; border-radius: 8px; margin-bottom: 15px;">
            <h4 style="color: #333; margin-top: 0;">Reported By</h4>
            <p style="color: #666;">User ID: ${issue.userId}</p>
            <p style="color: #666;">Date: ${new Date(issue.createdAt).toLocaleString()}</p>
          </div>
          
          ${issue.image ? `
          <div style="background: white; padding: 15px; border-radius: 8px; margin-bottom: 15px;">
            <h4 style="color: #333; margin-top: 0;">Attached Image</h4>
            <img src="http://localhost:5000${issue.image}" alt="Issue Image" style="max-width: 100%; border-radius: 4px;">
          </div>
          ` : ''}
          
          <div style="background: #e3f2fd; padding: 15px; border-radius: 8px; border-left: 4px solid #2196f3;">
            <h4 style="color: #1976d2; margin-top: 0;">Action Required</h4>
            <p style="color: #666; margin-bottom: 0;">Please review this issue and take appropriate action. You can update the status in the admin panel.</p>
          </div>
        </div>
        
        <div style="background: #333; color: white; padding: 15px; text-align: center; font-size: 12px;">
          <p style="margin: 0;">This is an automated notification from Civic Eye System</p>
          <p style="margin: 5px 0 0 0;">Admin Contact: ${process.env.ADMIN_PHONE || '+916305323077'}</p>
        </div>
      </div>
    `
  };

  await transporter.sendMail(mailOptions);
  return true;
}

// WhatsApp notification system
async function sendDepartmentWhatsApp(issue, department) {
  // Initialize Twilio client
  const client = twilio(
    process.env.TWILIO_ACCOUNT_SID || 'your-twilio-sid',
    process.env.TWILIO_AUTH_TOKEN || 'your-twilio-token'
  );

  const departmentPhone = getDepartmentPhone(department);
  const priority = getIssuePriority(issue);
  
  const message = `🚨 *Civic Eye - New Issue Assigned*

📋 *Issue:* ${issue.title}
📍 *Location:* ${issue.location}
📝 *Description:* ${issue.description}
⚡ *Priority:* ${priority}
👤 *Reported by:* User ID ${issue.userId}
📅 *Date:* ${new Date(issue.createdAt).toLocaleString()}

${issue.image ? '📷 *Image attached*' : ''}

Please review and take appropriate action to resolve this issue.

---
*Sent from Civic Eye System*
*Admin: ${process.env.ADMIN_PHONE || '+916305323077'}*`;

  try {
    await client.messages.create({
      body: message,
      from: `whatsapp:${process.env.TWILIO_WHATSAPP_NUMBER || '+14155238886'}`,
      to: `whatsapp:${departmentPhone}`
    });
    return true;
  } catch (error) {
    console.error('WhatsApp sending failed:', error);
    return false;
  }
}

// SMS notification system
async function sendDepartmentSMS(issue, department) {
  // Initialize Twilio client
  const client = twilio(
    process.env.TWILIO_ACCOUNT_SID || 'your-twilio-sid',
    process.env.TWILIO_AUTH_TOKEN || 'your-twilio-token'
  );

  const departmentPhone = getDepartmentPhone(department);
  const priority = getIssuePriority(issue);
  
  const message = `Civic Eye Alert - New Issue Assigned

Issue: ${issue.title}
Location: ${issue.location}
Description: ${issue.description}
Priority: ${priority}
Reported by: User ID ${issue.userId}
Date: ${new Date(issue.createdAt).toLocaleString()}

${issue.image ? 'Image attached' : ''}

Please review and take appropriate action.

Admin: ${process.env.ADMIN_PHONE || '+916305323077'}`;

  try {
    await client.messages.create({
      body: message,
      from: process.env.TWILIO_PHONE_NUMBER || '+14155238886',
      to: departmentPhone
    });
    return true;
  } catch (error) {
    console.error('SMS sending failed:', error);
    return false;
  }
}

// Department email mapping
function getDepartmentEmail(department) {
  const emailMap = {
    'Municipality Department': process.env.MUNICIPALITY_EMAIL || 'municipality@city.gov',
    'Electricity Department': process.env.ELECTRICITY_EMAIL || 'electricity@city.gov',
    'Water Board': process.env.WATER_EMAIL || 'water@city.gov',
    'Roads & Transport': process.env.ROADS_EMAIL || 'roads@city.gov',
    'Parks & Sanitation': process.env.PARKS_EMAIL || 'parks@city.gov'
  };
  
  return emailMap[department] || 'admin@city.gov';
}

// Department phone mapping
function getDepartmentPhone(department) {
  const phoneMap = {
    'Municipality Department': process.env.MUNICIPALITY_PHONE || '+916305323077',
    'Electricity Department': process.env.ELECTRICITY_PHONE || '+916305323077',
    'Water Board': process.env.WATER_PHONE || '+916305323077',
    'Roads & Transport': process.env.ROADS_PHONE || '+916305323077',
    'Parks & Sanitation': process.env.PARKS_PHONE || '+916305323077'
  };
  
  return phoneMap[department] || '+916305323077';
}

// Priority system based on issue type
function getIssuePriority(issue) {
  const { title, description } = issue;
  const issueText = `${title} ${description}`.toLowerCase();
  
  // High priority keywords
  const highPriority = ['emergency', 'urgent', 'danger', 'accident', 'fire', 'flood', 'power outage', 'water leak'];
  // Medium priority keywords  
  const mediumPriority = ['broken', 'damaged', 'not working', 'blocked', 'overflow'];
  
  for (const keyword of highPriority) {
    if (issueText.includes(keyword)) {
      return '🔴 HIGH';
    }
  }
  
  for (const keyword of mediumPriority) {
    if (issueText.includes(keyword)) {
      return '🟡 MEDIUM';
    }
  }
  
  return '🟢 LOW';
}

// Start server after DB connection
connectDB()
  .then(() => {
    app.listen(PORT, () => console.log(`✅ Server running at http://localhost:${PORT}`));
  })
  .catch((err) => {
    console.error('❌ MongoDB connection failed', err);
    process.exit(1);
  });