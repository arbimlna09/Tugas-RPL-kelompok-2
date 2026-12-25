const path = require('path');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const dbHost = (process.env.DB_HOST || '').trim();
const isLocalHost = !dbHost || dbHost === 'localhost' || dbHost === '127.0.0.1';
const isVercelCloudWithoutRemoteDb = Boolean(process.env.VERCEL) && isLocalHost;

// =========================================================
// Mode 1: Real MySQL Pool (Lokal XAMPP & Cloud MySQL Vercel)
// =========================================================
function createMysqlPool() {
  const config = {
    host: dbHost || 'localhost',
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'db_project_case',
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
  };

  if (process.env.DB_SSL === 'true') {
    config.ssl = { rejectUnauthorized: false };
  }

  const pool = mysql.createPool(config);

  // Jika menggunakan Cloud MySQL di Vercel, pastikan tabel utama otomatis tersedia
  if (process.env.VERCEL && !isLocalHost) {
    let tablesChecked = false;
    const origQuery = pool.query.bind(pool);
    pool.query = async (sql, params) => {
      if (!tablesChecked) {
        tablesChecked = true;
        await origQuery(`
          CREATE TABLE IF NOT EXISTS users (
            id INT AUTO_INCREMENT PRIMARY KEY,
            name VARCHAR(100) NOT NULL,
            email VARCHAR(120) NOT NULL UNIQUE,
            password VARCHAR(255) NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
          ) ENGINE=InnoDB
        `);
        await origQuery(`
          CREATE TABLE IF NOT EXISTS products (
            id INT AUTO_INCREMENT PRIMARY KEY,
            name VARCHAR(150) NOT NULL,
            category VARCHAR(100) NOT NULL,
            price DECIMAL(15, 2) NOT NULL DEFAULT 0,
            stock INT NOT NULL DEFAULT 0,
            user_id INT NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
          ) ENGINE=InnoDB
        `);
      }
      return origQuery(sql, params);
    };
  }

  return pool;
}

// =========================================================
// Mode 2: Serverless SQL-Compatible Store (Fallback di Vercel
// ketika Cloud MySQL belum dikonfigurasi di Environment Vars)
// =========================================================
function createServerlessFallbackStore() {
  const defaultPasswordHash = bcrypt.hashSync('123456', 10);
  const nowIso = () => new Date().toISOString();

  const users = [
    {
      id: 1,
      name: 'Arby',
      email: 'admin123@gmail.com',
      password: defaultPasswordHash,
      created_at: nowIso()
    },
    {
      id: 2,
      name: 'Admin Demo',
      email: 'admin@gmail.com',
      password: defaultPasswordHash,
      created_at: nowIso()
    }
  ];

  const products = [
    {
      id: 1,
      name: 'Mechanical Keyboard Wireless 75%',
      category: 'Elektronik',
      price: 1250000,
      stock: 14,
      user_id: 1,
      created_at: nowIso()
    },
    {
      id: 2,
      name: 'Studio Monitor Headphone Pro',
      category: 'Audio',
      price: 1850000,
      stock: 4,
      user_id: 1,
      created_at: nowIso()
    },
    {
      id: 3,
      name: 'USB-C Aluminum Hub 8-in-1',
      category: 'Aksesoris',
      price: 475000,
      stock: 22,
      user_id: 1,
      created_at: nowIso()
    },
    {
      id: 4,
      name: 'Minimalist Felt Desk Mat XL',
      category: 'Workspace',
      price: 240000,
      stock: 0,
      user_id: 1,
      created_at: nowIso()
    }
  ];

  const stockLogs = [
    {
      id: 1,
      product_id: 1,
      product_name: 'Mechanical Keyboard Wireless 75%',
      change_type: 'masuk',
      qty_change: 14,
      prev_stock: 0,
      new_stock: 14,
      note: 'Stok awal katalog cloud',
      user_id: 1,
      created_at: nowIso()
    },
    {
      id: 2,
      product_id: 2,
      product_name: 'Studio Monitor Headphone Pro',
      change_type: 'masuk',
      qty_change: 4,
      prev_stock: 0,
      new_stock: 4,
      note: 'Stok awal katalog cloud',
      user_id: 1,
      created_at: nowIso()
    }
  ];

  let userSeq = users.length + 1;
  let prodSeq = products.length + 1;
  let logSeq = stockLogs.length + 1;

  const findUserName = (uid) => {
    const u = users.find((item) => Number(item.id) === Number(uid));
    return u ? u.name : null;
  };

  return {
    async query(sql, params = []) {
      const norm = String(sql).replace(/\s+/g, ' ').trim();

      if (norm.startsWith('CREATE TABLE')) {
        return [{}];
      }

      // USERS
      if (norm.startsWith('SELECT id FROM users WHERE email = ?')) {
        const rows = users
          .filter((u) => u.email === params[0])
          .slice(0, 1)
          .map((u) => ({ id: u.id }));
        return [rows];
      }

      if (norm.startsWith('INSERT INTO users')) {
        const newUser = {
          id: userSeq++,
          name: params[0],
          email: params[1],
          password: params[2],
          created_at: nowIso()
        };
        users.push(newUser);
        return [{ insertId: newUser.id, affectedRows: 1 }];
      }

      if (norm.startsWith('SELECT id, name, email, password FROM users WHERE email = ?')) {
        const rows = users.filter((u) => u.email === params[0]).slice(0, 1);
        return [rows];
      }

      // PRODUCTS
      if (norm.includes('FROM products p') && norm.includes('ORDER BY')) {
        const rows = [...products]
          .sort((a, b) => Number(b.id) - Number(a.id))
          .map((p) => ({
            ...p,
            created_by: findUserName(p.user_id)
          }));
        return [rows];
      }

      if (norm.startsWith('INSERT INTO products')) {
        const newProd = {
          id: prodSeq++,
          name: params[0],
          category: params[1],
          price: Number(params[2]),
          stock: Number(params[3]),
          user_id: Number(params[4]),
          created_at: nowIso()
        };
        products.push(newProd);
        return [{ insertId: newProd.id, affectedRows: 1 }];
      }

      if (norm.includes('FROM products p') && norm.includes('WHERE p.id = ?')) {
        const rows = products
          .filter((p) => Number(p.id) === Number(params[0]))
          .map((p) => ({
            ...p,
            created_by: findUserName(p.user_id)
          }));
        return [rows];
      }

      if (norm.startsWith('SELECT id, name, category, price, stock FROM products WHERE id = ?')) {
        const rows = products
          .filter((p) => Number(p.id) === Number(params[0]))
          .slice(0, 1);
        return [rows];
      }

      if (norm.startsWith('SELECT id, name, stock FROM products WHERE id = ?')) {
        const rows = products
          .filter((p) => Number(p.id) === Number(params[0]))
          .slice(0, 1)
          .map((p) => ({ id: p.id, name: p.name, stock: p.stock }));
        return [rows];
      }

      if (norm.startsWith('SELECT id FROM products WHERE id = ?')) {
        const rows = products
          .filter((p) => Number(p.id) === Number(params[0]))
          .slice(0, 1)
          .map((p) => ({ id: p.id }));
        return [rows];
      }

      if (norm.startsWith('UPDATE products SET')) {
        const target = products.find((p) => Number(p.id) === Number(params[4]));
        if (!target) return [{ affectedRows: 0 }];
        target.name = params[0];
        target.category = params[1];
        target.price = Number(params[2]);
        target.stock = Number(params[3]);
        return [{ affectedRows: 1 }];
      }

      if (norm.startsWith('DELETE FROM products WHERE id = ?')) {
        const idx = products.findIndex((p) => Number(p.id) === Number(params[0]));
        if (idx === -1) return [{ affectedRows: 0 }];
        products.splice(idx, 1);
        return [{ affectedRows: 1 }];
      }

      // STOCK LOGS
      if (norm.startsWith('INSERT INTO stock_logs')) {
        const entry = {
          id: logSeq++,
          product_id: params[0],
          product_name: params[1],
          change_type: params[2],
          qty_change: Number(params[3]) || 0,
          prev_stock: Number(params[4]) || 0,
          new_stock: Number(params[5]) || 0,
          note: params[6],
          user_id: params[7],
          created_at: nowIso()
        };
        stockLogs.push(entry);
        return [{ insertId: entry.id, affectedRows: 1 }];
      }

      if (norm.includes('FROM stock_logs l')) {
        const rows = [...stockLogs]
          .sort((a, b) => Number(b.id) - Number(a.id))
          .slice(0, 100)
          .map((l) => ({
            ...l,
            actor_name: findUserName(l.user_id)
          }));
        return [rows];
      }

      return [[]];
    }
  };
}

module.exports = isVercelCloudWithoutRemoteDb
  ? createServerlessFallbackStore()
  : createMysqlPool();
