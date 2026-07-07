import express from 'express';
import path from 'path';
import fs from 'fs';
import { createServer as createViteServer } from 'vite';
import { INITIAL_DATABASE } from './src/sampleData.js';

async function startServer() {
  const app = express();
  // ✅ CLOUD FIX: Use PORT from environment (Render/Railway inject this)
  const PORT = parseInt(process.env.PORT || '3000', 10);

  // Set limits higher to safely support base64 avatars/user profile pictures
  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ limit: '50mb', extended: true }));

  // Create workspace directories for reliable local filesystem-backed storage
  const DATA_DIR = path.join(process.cwd(), 'data');
  const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
  const DB_FILE = path.join(DATA_DIR, 'db.json');

  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(BACKUPS_DIR)) {
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  }

  // If local database file doesn't exist, seed it with initial baseline data
  if (!fs.existsSync(DB_FILE)) {
    try {
      fs.writeFileSync(DB_FILE, JSON.stringify(INITIAL_DATABASE, null, 2), 'utf8');
      console.log(`[Database] Seeding new localized persistent ledger file at ${DB_FILE}`);
    } catch (err) {
      console.error('[Database] Failed to seed local JSON database file:', err);
    }
  }

  // --- API ROUTING ENDPOINTS ---

  // 1. Fetch live consolidated database state
  app.get('/api/db', (req, res) => {
    try {
      if (!fs.existsSync(DB_FILE)) {
        return res.json(INITIAL_DATABASE);
      }
      const raw = fs.readFileSync(DB_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      res.json(parsed);
    } catch (err) {
      console.error('[API] Error reading database file:', err);
      res.json(INITIAL_DATABASE);
    }
  });

  // 2. Commit/Sync live consolidated database state
  app.post('/api/db', (req, res) => {
    try {
      const data = req.body;
      if (!data) {
        return res.status(400).json({ error: 'Payload empty' });
      }
      fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2), 'utf8');
      res.json({ success: true, timestamp: new Date().toISOString() });
    } catch (err) {
      console.error('[API] Error saving database file:', err);
      res.status(500).json({ error: 'Failed to write data to local disk server file' });
    }
  });

  // 3. Create real physical server file backup
  app.post('/api/backups/create', (req, res) => {
    try {
      const { label, notes, state } = req.body;
      if (!label) {
        return res.status(400).json({ error: 'Label is mandatory for structured backup snapshots' });
      }

      const cleanLabel = label.replace(/[^a-z0-9]/gi, '_').toLowerCase();
      const filename = `backup_${cleanLabel}_${Date.now()}.json`;
      const filePath = path.join(BACKUPS_DIR, filename);

      fs.writeFileSync(filePath, JSON.stringify(state, null, 2), 'utf8');

      const manifestFile = path.join(BACKUPS_DIR, 'backups_manifest.json');
      let manifest: any[] = [];
      if (fs.existsSync(manifestFile)) {
        try {
          manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
        } catch {
          manifest = [];
        }
      }

      const newBackupRecord = {
        id: `bs-serv-${Date.now()}`,
        filename,
        label,
        timestamp: new Date().toLocaleString('en-US', {
          year: 'numeric', month: 'short', day: '2-digit',
          hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true
        }),
        notes: notes || 'Local physical server checkpoint.'
      };

      manifest.unshift(newBackupRecord);
      fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2), 'utf8');

      res.json({ success: true, backup: newBackupRecord });
    } catch (err) {
      console.error('[API] Failed to generate backup:', err);
      res.status(500).json({ error: 'Failed to generate physical backup storage' });
    }
  });

  // 4. List all physical backups stored on this server
  app.get('/api/backups', (req, res) => {
    try {
      const manifestFile = path.join(BACKUPS_DIR, 'backups_manifest.json');
      if (fs.existsSync(manifestFile)) {
        const list = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
        return res.json(list);
      }
      res.json([]);
    } catch (err) {
      res.json([]);
    }
  });

  // 5. Restore specific physical server snapshot
  app.post('/api/backups/restore', (req, res) => {
    try {
      const { filename } = req.body;
      if (!filename) {
        return res.status(400).json({ error: 'Filename is required' });
      }

      const filePath = path.join(BACKUPS_DIR, filename);
      if (!fs.existsSync(filePath)) {
        return res.status(404).json({ error: 'Physical snapshot point not found' });
      }

      const rawBackup = fs.readFileSync(filePath, 'utf8');
      fs.writeFileSync(DB_FILE, rawBackup, 'utf8');

      res.json({ success: true, restoredState: JSON.parse(rawBackup) });
    } catch (err) {
      console.error('[API] Restore fault:', err);
      res.status(500).json({ error: 'Failed to restore target database file' });
    }
  });

  // 6. Delete a specific physical backup
  app.delete('/api/backups/:filename', (req, res) => {
    try {
      const { filename } = req.params;
      const filePath = path.join(BACKUPS_DIR, filename);

      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }

      const manifestFile = path.join(BACKUPS_DIR, 'backups_manifest.json');
      if (fs.existsSync(manifestFile)) {
        let manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
        manifest = manifest.filter((b: any) => b.filename !== filename);
        fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2), 'utf8');
      }

      res.json({ success: true });
    } catch (err) {
      console.error('[API] Delete backup fault:', err);
      res.status(500).json({ error: 'Failed to delete backup file' });
    }
  });

  // 7. Info/status route
  app.get('/api/status', (req, res) => {
    res.json({
      status: 'online',
      environment: process.env.NODE_ENV || 'development',
      platform: process.env.RENDER ? 'Render Cloud' : 'Local Server',
      dbPath: DB_FILE,
      backupsCount: fs.existsSync(BACKUPS_DIR) ? fs.readdirSync(BACKUPS_DIR).filter(f => f.endsWith('.json') && f !== 'backups_manifest.json').length : 0,
      timestamp: new Date().toISOString()
    });
  });

  // --- INTEGRATION WITH FRONTEND ASSETS & MIDDLEWARES ---

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`====================================================`);
    console.log(`🚀 Project Cost Tracker Server running!`);
    console.log(`🌐 Access at: http://localhost:${PORT}`);
    console.log(`🔧 Environment: ${process.env.NODE_ENV || 'development'}`);
    console.log(`====================================================`);
  });
}

startServer();
