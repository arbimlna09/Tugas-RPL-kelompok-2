const path = require('path');
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const db = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'rahasia_default_jwt';

// Middleware global
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

// ==========================================
// Auto-init tabel stock_logs (aman tanpa merusak tabel lama)
// ==========================================
let stockLogsTableReady = false;

async function ensureStockLogsTable() {
  if (stockLogsTableReady) return;
  await db.query(`
    CREATE TABLE IF NOT EXISTS stock_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      product_id INT NULL,
      product_name VARCHAR(150) NOT NULL,
      change_type VARCHAR(30) NOT NULL,
      qty_change INT NOT NULL DEFAULT 0,
      prev_stock INT NOT NULL DEFAULT 0,
      new_stock INT NOT NULL DEFAULT 0,
      note VARCHAR(255) NULL,
      user_id INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB
  `);
  stockLogsTableReady = true;
}

async function recordStockLog({
  productId,
  productName,
  changeType,
  qtyChange,
  prevStock,
  newStock,
  note,
  userId
}) {
  try {
    await ensureStockLogsTable();
    await db.query(
      `INSERT INTO stock_logs
        (product_id, product_name, change_type, qty_change, prev_stock, new_stock, note, user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        productId || null,
        productName,
        changeType,
        qtyChange,
        prevStock,
        newStock,
        note || null,
        userId || null
      ]
    );
  } catch (err) {
    console.warn('Stock log warning:', err.message);
  }
}

// ==========================================
// Middleware Proteksi JWT
// ==========================================
function verifyToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      message: 'Akses ditolak. Token tidak ditemukan atau format tidak valid.'
    });
  }

  const token = authHeader.split(' ')[1];

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch (err) {
    return res.status(401).json({
      message: 'Sesi telah berakhir atau token tidak valid. Silakan login kembali.'
    });
  }
}

// ==========================================
// Endpoint Autentikasi
// ==========================================

// POST /api/register - Registrasi akun baru
app.post('/api/register', async (req, res) => {
  try {
    const { name, email, password } = req.body;

    if (!name || !email || !password) {
      return res.status(400).json({
        message: 'Nama, email, dan password wajib diisi.'
      });
    }

    const cleanName = String(name).trim();
    const cleanEmail = String(email).trim().toLowerCase();

    if (String(password).length < 6) {
      return res.status(400).json({
        message: 'Password minimal terdiri dari 6 karakter.'
      });
    }

    // Cek email duplikat
    const [existingUsers] = await db.query(
      'SELECT id FROM users WHERE email = ? LIMIT 1',
      [cleanEmail]
    );

    if (existingUsers.length > 0) {
      return res.status(409).json({
        message: 'Email sudah terdaftar. Silakan gunakan email lain atau login.'
      });
    }

    // Hash password dengan bcrypt
    const hashedPassword = await bcrypt.hash(String(password), 10);

    const [result] = await db.query(
      'INSERT INTO users (name, email, password) VALUES (?, ?, ?)',
      [cleanName, cleanEmail, hashedPassword]
    );

    return res.status(201).json({
      message: 'Registrasi berhasil! Silakan login dengan akun Anda.',
      user: {
        id: result.insertId,
        name: cleanName,
        email: cleanEmail
      }
    });
  } catch (error) {
    console.error('Register error:', error);
    return res.status(500).json({
      message: 'Terjadi kesalahan pada server saat registrasi.'
    });
  }
});

// POST /api/login - Login & generate JWT (2 jam)
app.post('/api/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({
        message: 'Email dan password wajib diisi.'
      });
    }

    const cleanEmail = String(email).trim().toLowerCase();

    const [users] = await db.query(
      'SELECT id, name, email, password FROM users WHERE email = ? LIMIT 1',
      [cleanEmail]
    );

    if (users.length === 0) {
      return res.status(401).json({
        message: 'Email atau password salah.'
      });
    }

    const user = users[0];
    const isPasswordMatch = await bcrypt.compare(String(password), user.password);

    if (!isPasswordMatch) {
      return res.status(401).json({
        message: 'Email atau password salah.'
      });
    }

    const payload = {
      id: user.id,
      name: user.name,
      email: user.email
    };

    const token = jwt.sign(payload, JWT_SECRET, { expiresIn: '2h' });

    return res.status(200).json({
      message: 'Login berhasil!',
      token,
      user: payload
    });
  } catch (error) {
    console.error('Login error:', error);
    return res.status(500).json({
      message: 'Terjadi kesalahan pada server saat login.'
    });
  }
});

// ==========================================
// Endpoint CRUD Produk & Riwayat Stok (Diproteksi verifyToken)
// ==========================================

// GET /api/products - Ambil semua produk (urut terbaru)
app.get('/api/products', verifyToken, async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT p.id, p.name, p.category, p.price, p.stock, p.user_id, p.created_at,
              u.name AS created_by
       FROM products p
       LEFT JOIN users u ON p.user_id = u.id
       ORDER BY p.created_at DESC, p.id DESC`
    );

    return res.status(200).json({
      message: 'Data produk berhasil diambil.',
      data: rows
    });
  } catch (error) {
    console.error('Get products error:', error);
    return res.status(500).json({
      message: 'Gagal mengambil data produk dari database.'
    });
  }
});

// POST /api/products - Tambah produk baru
app.post('/api/products', verifyToken, async (req, res) => {
  try {
    const { name, category, price, stock } = req.body;

    if (!name || !category || price === undefined || stock === undefined) {
      return res.status(400).json({
        message: 'Nama produk, kategori, harga, dan stok wajib diisi.'
      });
    }

    const cleanName = String(name).trim();
    const cleanCategory = String(category).trim();

    if (!cleanName || !cleanCategory) {
      return res.status(400).json({
        message: 'Nama produk dan kategori tidak boleh kosong.'
      });
    }

    const parsedPrice = Number(price);
    const parsedStock = Number(stock);

    if (Number.isNaN(parsedPrice) || parsedPrice < 0) {
      return res.status(400).json({
        message: 'Harga produk harus berupa angka valid (minimal 0).'
      });
    }

    if (!Number.isInteger(parsedStock) || parsedStock < 0) {
      return res.status(400).json({
        message: 'Stok produk harus berupa bilangan bulat (minimal 0).'
      });
    }

    const [result] = await db.query(
      'INSERT INTO products (name, category, price, stock, user_id) VALUES (?, ?, ?, ?, ?)',
      [cleanName, cleanCategory, parsedPrice, parsedStock, req.user.id]
    );

    await recordStockLog({
      productId: result.insertId,
      productName: cleanName,
      changeType: 'masuk',
      qtyChange: parsedStock,
      prevStock: 0,
      newStock: parsedStock,
      note: 'Produk baru ditambahkan',
      userId: req.user.id
    });

    const [createdRows] = await db.query(
      `SELECT p.id, p.name, p.category, p.price, p.stock, p.user_id, p.created_at,
              u.name AS created_by
       FROM products p
       LEFT JOIN users u ON p.user_id = u.id
       WHERE p.id = ?`,
      [result.insertId]
    );

    return res.status(201).json({
      message: 'Produk berhasil ditambahkan.',
      data: createdRows[0]
    });
  } catch (error) {
    console.error('Create product error:', error);
    return res.status(500).json({
      message: 'Gagal menambahkan produk baru.'
    });
  }
});

// PUT /api/products/:id - Edit data produk atau update stok berdasarkan ID
app.put('/api/products/:id', verifyToken, async (req, res) => {
  try {
    const productId = Number(req.params.id);
    const { name, category, price, stock, source } = req.body;

    if (!Number.isInteger(productId) || productId <= 0) {
      return res.status(400).json({ message: 'ID produk tidak valid.' });
    }

    if (!name || !category || price === undefined || stock === undefined) {
      return res.status(400).json({
        message: 'Nama produk, kategori, harga, dan stok wajib diisi.'
      });
    }

    const cleanName = String(name).trim();
    const cleanCategory = String(category).trim();

    if (!cleanName || !cleanCategory) {
      return res.status(400).json({
        message: 'Nama produk dan kategori tidak boleh kosong.'
      });
    }

    const parsedPrice = Number(price);
    const parsedStock = Number(stock);

    if (Number.isNaN(parsedPrice) || parsedPrice < 0) {
      return res.status(400).json({
        message: 'Harga produk harus berupa angka valid (minimal 0).'
      });
    }

    if (!Number.isInteger(parsedStock) || parsedStock < 0) {
      return res.status(400).json({
        message: 'Stok produk harus berupa bilangan bulat (minimal 0).'
      });
    }

    const [existing] = await db.query(
      'SELECT id, name, category, price, stock FROM products WHERE id = ? LIMIT 1',
      [productId]
    );

    if (existing.length === 0) {
      return res.status(404).json({
        message: 'Produk tidak ditemukan.'
      });
    }

    const prevProduct = existing[0];
    const prevStock = Number(prevProduct.stock) || 0;
    const diff = parsedStock - prevStock;

    await db.query(
      'UPDATE products SET name = ?, category = ?, price = ?, stock = ? WHERE id = ?',
      [cleanName, cleanCategory, parsedPrice, parsedStock, productId]
    );

    let changeType = 'edit';
    let note = 'Perubahan data produk';
    if (source === 'quick') {
      changeType = diff >= 0 ? 'masuk' : 'keluar';
      note = diff >= 0 ? 'Penambahan stok cepat (+)' : 'Pengurangan stok cepat (-)';
    } else if (diff > 0) {
      changeType = 'masuk';
      note = 'Penyesuaian tambah stok via Edit';
    } else if (diff < 0) {
      changeType = 'keluar';
      note = 'Penyesuaian kurang stok via Edit';
    }

    await recordStockLog({
      productId,
      productName: cleanName,
      changeType,
      qtyChange: diff,
      prevStock,
      newStock: parsedStock,
      note,
      userId: req.user.id
    });

    const [updatedRows] = await db.query(
      `SELECT p.id, p.name, p.category, p.price, p.stock, p.user_id, p.created_at,
              u.name AS created_by
       FROM products p
       LEFT JOIN users u ON p.user_id = u.id
       WHERE p.id = ?`,
      [productId]
    );

    return res.status(200).json({
      message: 'Produk berhasil diperbarui.',
      data: updatedRows[0]
    });
  } catch (error) {
    console.error('Update product error:', error);
    return res.status(500).json({
      message: 'Gagal memperbarui data produk.'
    });
  }
});

// DELETE /api/products/:id - Hapus produk berdasarkan ID
app.delete('/api/products/:id', verifyToken, async (req, res) => {
  try {
    const productId = Number(req.params.id);

    if (!Number.isInteger(productId) || productId <= 0) {
      return res.status(400).json({ message: 'ID produk tidak valid.' });
    }

    const [existing] = await db.query(
      'SELECT id, name, stock FROM products WHERE id = ? LIMIT 1',
      [productId]
    );

    if (existing.length === 0) {
      return res.status(404).json({
        message: 'Produk tidak ditemukan.'
      });
    }

    const target = existing[0];
    await db.query('DELETE FROM products WHERE id = ?', [productId]);

    await recordStockLog({
      productId,
      productName: target.name,
      changeType: 'keluar',
      qtyChange: -(Number(target.stock) || 0),
      prevStock: Number(target.stock) || 0,
      newStock: 0,
      note: 'Produk dihapus dari katalog',
      userId: req.user.id
    });

    return res.status(200).json({
      message: 'Produk berhasil dihapus.'
    });
  } catch (error) {
    console.error('Delete product error:', error);
    return res.status(500).json({
      message: 'Gagal menghapus data produk.'
    });
  }
});

// GET /api/stock-logs - Ambil riwayat mutasi stok terbaru (Diproteksi verifyToken)
app.get('/api/stock-logs', verifyToken, async (req, res) => {
  try {
    await ensureStockLogsTable();
    const [rows] = await db.query(
      `SELECT l.id, l.product_id, l.product_name, l.change_type, l.qty_change,
              l.prev_stock, l.new_stock, l.note, l.created_at,
              u.name AS actor_name
       FROM stock_logs l
       LEFT JOIN users u ON l.user_id = u.id
       ORDER BY l.created_at DESC, l.id DESC
       LIMIT 100`
    );

    return res.status(200).json({
      message: 'Riwayat stok berhasil diambil.',
      data: rows
    });
  } catch (error) {
    console.error('Get stock logs error:', error);
    return res.status(500).json({
      message: 'Gagal mengambil riwayat mutasi stok.'
    });
  }
});

// Fallback ke index.html untuk route frontend
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Server berjalan di http://localhost:${PORT}`);
  });
}

module.exports = app;
