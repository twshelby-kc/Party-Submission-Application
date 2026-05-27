require('dotenv').config();
const express = require('express');
const multer = require('multer');
const { createClient } = require('@supabase/supabase-js');
const cors = require('cors');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// Supabase client
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_ANON_KEY
);

// Vestaboard display constraints
// 6 rows x 22 columns
// Format: "NAME: MESSAGE"
// We'll allow up to 5 rows of text (132 chars usable), reserve 1 row for spacing
const MAX_DISPLAY_CHARS = 110; // conservative limit for name + ": " + message across ~5 rows of 22

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Multer: store photos in memory for upload to Supabase Storage
const storage = multer.memoryStorage();
const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
  fileFilter: (req, file, cb) => {
    const allowed = ['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp'];
    if (allowed.includes(file.mimetype)) cb(null, true);
    else cb(new Error('Only image files are allowed'));
  }
});

// POST /submit — accept message + optional photo
app.post('/submit', upload.single('photo'), async (req, res) => {
  try {
    const { name, message } = req.body;

    if (!name || !message) {
      return res.status(400).json({ error: 'Name and message are required.' });
    }

    const trimmedName = name.trim().substring(0, 40);
    const combinedLength = trimmedName.length + 2 + message.trim().length; // "NAME: MESSAGE"

    if (combinedLength > MAX_DISPLAY_CHARS) {
      const maxMsg = MAX_DISPLAY_CHARS - trimmedName.length - 2;
      return res.status(400).json({
        error: `Your message is too long. Please keep it under ${maxMsg} characters so it fits on the display.`,
        maxMessageLength: maxMsg
      });
    }

    const trimmedMessage = message.trim();
    let photoUrl = null;

    // Upload photo to Supabase Storage if provided
    if (req.file) {
      const ext = req.file.originalname.split('.').pop();
      const filename = `${Date.now()}-${Math.random().toString(36).substring(2)}.${ext}`;
      const { data: uploadData, error: uploadError } = await supabase.storage
        .from('party-photos')
        .upload(filename, req.file.buffer, {
          contentType: req.file.mimetype,
          upsert: false
        });

      if (uploadError) {
        console.error('Photo upload error:', uploadError);
        // Don't fail the whole submission for a photo error
      } else {
        const { data: urlData } = supabase.storage
          .from('party-photos')
          .getPublicUrl(filename);
        photoUrl = urlData.publicUrl;
      }
    }

    // Insert message into database
    const { data, error } = await supabase
      .from('messages')
      .insert([{
        name: trimmedName,
        message: trimmedMessage,
        photo_url: photoUrl,
        displayed: false,
        created_at: new Date().toISOString()
      }])
      .select()
      .single();

    if (error) {
      console.error('DB insert error:', error);
      return res.status(500).json({ error: 'Failed to save your message. Please try again.' });
    }

    res.json({ success: true, id: data.id });
  } catch (err) {
    console.error('Submit error:', err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// GET /max-length?name=NAME — return max message length for a given name
app.get('/max-length', (req, res) => {
  const name = (req.query.name || '').trim().substring(0, 40);
  const maxMsg = MAX_DISPLAY_CHARS - name.length - 2;
  res.json({ maxMessageLength: Math.max(maxMsg, 10) });
});

// GET /admin — simple photo gallery for party organizer
app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

// GET /api/admin/messages — list all messages (for admin view)
app.get('/api/admin/messages', async (req, res) => {
  const { data, error } = await supabase
    .from('messages')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) return res.status(500).json({ error: error.message });
  res.json(data);
});

app.listen(PORT, () => {
  console.log(`Submission app running on port ${PORT}`);
});
