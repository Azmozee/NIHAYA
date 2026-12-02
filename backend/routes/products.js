// ============================================================================
// FILE: backend/routes/products.js
// WHAT IT DOES:
//   Handles all Admin Category & Product Inventory endpoints:
//   - GET/POST        /api/categories             -> List or create categories
//   - PUT/DELETE      /api/categories/:id         -> Edit (cascading name) or delete category
//   - GET/POST        /api/products               -> List (with search/filter/sort/page) or create product
//   - GET             /api/products/export        -> Download filtered inventory as CSV
//   - PATCH           /api/products/:id/visibility-> Quick Published / Hidden / Out of Stock switch
//   - GET/PUT/DELETE  /api/products/:id           -> View, edit, or delete one product + clean old images
//
// SEARCH TAGS:
//   [SEARCH: ADMIN-CATEGORIES]  [SEARCH: ADMIN-PRODUCTS]  [SEARCH: PRODUCTS-CSV]
// ============================================================================

'use strict';

const crypto = require('node:crypto');
const {
  db,
  HttpError,
  slugify,
  safeJsonParse,
  normalizeVisibility,
  persistUploadedFile,
  persistGallery,
  deleteUploadIfUnused,
  runInTransaction,
  serializeCategory,
  serializeProduct,
} = require('../db');
const {
  ALLOWED_VISIBILITY_STATUSES,
  ALLOWED_CATEGORY_STOCK,
  ALLOWED_CATEGORY_VISIBILITY,
  getLocalDateKey,
  requireAdmin,
  sendJson,
  readJsonBody,
  sendCsv,
  cleanText,
  cleanColors,
  cleanSpecs,
  parsePagination,
  runPaginatedQuery,
} = require('../helpers');

// Shared WHERE-clause builder used by both GET /api/products and GET /api/products/export
// so search, category, and visibility filters always behave identically.
function buildProductFilterSql(searchParams) {
  const q = (searchParams.get('q') || searchParams.get('search') || '').trim().toLowerCase().slice(0, 120);
  const category = (searchParams.get('category') || '').trim();
  const filter = (searchParams.get('filter') || '').trim();

  const where = [];
  const params = [];

  if (q) {
    const like = `%${q}%`;
    where.push('(LOWER(name) LIKE ? OR LOWER(category) LIKE ? OR LOWER(brand) LIKE ?)');
    params.push(like, like, like);
  }
  if (category && category !== 'All') {
    where.push('category = ?');
    params.push(category);
  }
  if (filter && filter !== 'All') {
    if (filter === 'Published') where.push("visibility_status = 'Published' AND show_on_website = 1 AND stock > 0");
    else if (filter === 'Hidden') where.push("(visibility_status = 'Hidden' OR show_on_website = 0)");
    else if (filter === 'Out of Stock' || filter === 'Out of stock') where.push("(visibility_status = 'Out of Stock' OR stock <= 0)");
    else if (filter === 'Low stock') where.push('stock > 0 AND stock <= 9');
  }

  return {
    q,
    category,
    filter,
    whereSql: where.length ? `WHERE ${where.join(' AND ')}` : '',
    params,
  };
}

async function handleProductRoutes(req, res, method, pathname, parsedUrl) {
  // --------------------------------------------------------------------------
  // [SEARCH: ADMIN-CATEGORIES] GET & POST /api/categories
  // --------------------------------------------------------------------------
  if (pathname === '/api/categories') {
    if (method === 'GET') {
      const auth = requireAdmin(req, res);
      if (!auth) return true;
      const rows = db.prepare('SELECT * FROM categories ORDER BY name ASC').all();
      sendJson(req, res, 200, rows.map(serializeCategory));
      return true;
    }

    if (method === 'POST') {
      const auth = requireAdmin(req, res, { requireCsrf: true });
      if (!auth) return true;

      const body = await readJsonBody(req);
      const name = cleanText(body.name, 80, 'Category name', { required: true, minLen: 2 });
      const slug = slugify(name);

      const duplicate = db
        .prepare('SELECT id FROM categories WHERE LOWER(name) = LOWER(?) OR LOWER(slug) = LOWER(?)')
        .get(name, slug);
      if (duplicate) throw new HttpError(409, `Category "${name}" already exists.`);

      const stockStatus = cleanText(body.stockStatus || 'In stock', 30, 'Stock status');
      const visibility = cleanText(body.visibility || 'Visible in shop', 30, 'Visibility');
      if (!ALLOWED_CATEGORY_STOCK.has(stockStatus)) throw new HttpError(400, 'Invalid category stock status.');
      if (!ALLOWED_CATEGORY_VISIBILITY.has(visibility)) throw new HttpError(400, 'Invalid category visibility.');

      const now = new Date().toISOString();
      const id = `cat-${slug}-${Date.now().toString().slice(-4)}`;
      const image = persistUploadedFile(body.image, 'cat');

      db.prepare(
        'INSERT INTO categories (id, name, slug, image, stock_status, visibility, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(id, name, slug, image, stockStatus, visibility, now, now);

      sendJson(req, res, 201, serializeCategory(db.prepare('SELECT * FROM categories WHERE id = ?').get(id)));
      return true;
    }
  }

  // --------------------------------------------------------------------------
  // [SEARCH: ADMIN-CATEGORIES] PUT & DELETE /api/categories/:id
  // --------------------------------------------------------------------------
  const catIdMatch = pathname.match(/^\/api\/categories\/([^/]+)$/);
  if (catIdMatch) {
    const auth = requireAdmin(req, res, { requireCsrf: method !== 'GET' });
    if (!auth) return true;

    const id = decodeURIComponent(catIdMatch[1]).slice(0, 80);
    const existing = db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
    if (!existing) throw new HttpError(404, 'Category not found.');

    if (method === 'PUT') {
      const body = await readJsonBody(req);
      const name = cleanText(body.name ?? existing.name, 80, 'Category name', { required: true, minLen: 2 });
      const slug = slugify(name);

      // Prevent renaming into another existing category's name/slug
      const duplicate = db
        .prepare('SELECT id FROM categories WHERE (LOWER(name) = LOWER(?) OR LOWER(slug) = LOWER(?)) AND id != ?')
        .get(name, slug, id);
      if (duplicate) throw new HttpError(409, `Category "${name}" already exists.`);

      const stockStatus = cleanText(body.stockStatus ?? existing.stock_status, 30, 'Stock status');
      const visibility = cleanText(body.visibility ?? existing.visibility, 30, 'Visibility');
      if (!ALLOWED_CATEGORY_STOCK.has(stockStatus)) throw new HttpError(400, 'Invalid category stock status.');
      if (!ALLOWED_CATEGORY_VISIBILITY.has(visibility)) throw new HttpError(400, 'Invalid category visibility.');

      const image = body.image !== undefined ? persistUploadedFile(body.image, 'cat') : existing.image;
      const now = new Date().toISOString();

      runInTransaction(() => {
        db.prepare(
          'UPDATE categories SET name = ?, slug = ?, image = ?, stock_status = ?, visibility = ?, updated_at = ? WHERE id = ?'
        ).run(name, slug, image, stockStatus, visibility, now, id);

        // If the category was renamed, update every product inside it so none get orphaned
        if (name !== existing.name) {
          db.prepare('UPDATE products SET category = ?, updated_at = ? WHERE category = ?').run(name, now, existing.name);
        }
      });

      if (existing.image && existing.image !== image) deleteUploadIfUnused(existing.image);
      sendJson(req, res, 200, serializeCategory(db.prepare('SELECT * FROM categories WHERE id = ?').get(id)));
      return true;
    }

    if (method === 'DELETE') {
      const linkedCount = Number(
        db.prepare('SELECT COUNT(*) AS count FROM products WHERE LOWER(category) = LOWER(?)').get(existing.name)?.count
      ) || 0;
      if (linkedCount > 0) {
        throw new HttpError(
          409,
          `Cannot delete category "${existing.name}" because ${linkedCount} ${linkedCount === 1 ? 'product is' : 'products are'} still assigned to it. Reassign or delete ${linkedCount === 1 ? 'that product' : 'those products'} first.`
        );
      }

      db.prepare('DELETE FROM categories WHERE id = ?').run(id);
      if (existing.image) deleteUploadIfUnused(existing.image);
      sendJson(req, res, 200, { deleted: true, id });
      return true;
    }
  }

  // --------------------------------------------------------------------------
  // [SEARCH: ADMIN-PRODUCTS] GET & POST /api/products
  // --------------------------------------------------------------------------
  if (pathname === '/api/products') {
    if (method === 'GET') {
      const auth = requireAdmin(req, res);
      if (!auth) return true;

      const sp = parsedUrl.searchParams;
      const paged = parsePagination(sp, { defaultLimit: 10 });
      const { q, category, filter, whereSql, params } = buildProductFilterSql(sp);
      const sortParam = (sp.get('sort') || 'created_at').trim().toLowerCase();
      const dir = String(sp.get('dir') || 'desc').trim().toLowerCase() === 'asc' ? 'ASC' : 'DESC';

      // When called with no query params (e.g. from the Categories grid), return a plain array
      const wantsPaginated =
        paged.hasExplicit ||
        Boolean(q) ||
        Boolean(category && category !== 'All') ||
        Boolean(filter && filter !== 'All') ||
        sp.has('sort') ||
        sp.has('dir');

      if (!wantsPaginated) {
        const rows = db.prepare('SELECT * FROM products ORDER BY datetime(created_at) DESC').all();
        sendJson(req, res, 200, rows.map(serializeProduct));
        return true;
      }

      const sortColumns = {
        name: 'LOWER(name)',
        price: 'price',
        stock: 'stock',
        sales: 'sales',
        category: 'LOWER(category)',
        created_at: 'datetime(created_at)',
      };

      const { items, pagination } = runPaginatedQuery({
        table: 'products',
        whereSql,
        params,
        orderCol: sortColumns[sortParam] || 'datetime(created_at)',
        dir,
        paged,
        serialize: serializeProduct,
        forceLimit: true,
      });

      const summaryRow = db
        .prepare(
          `SELECT
             COUNT(*) AS totalProducts,
             SUM(CASE WHEN visibility_status = 'Published' AND show_on_website = 1 AND stock > 0 THEN 1 ELSE 0 END) AS publishedCount,
             SUM(CASE WHEN visibility_status = 'Hidden' OR show_on_website = 0 THEN 1 ELSE 0 END) AS hiddenCount,
             SUM(CASE WHEN stock > 0 AND stock <= 9 THEN 1 ELSE 0 END) AS lowStockCount
           FROM products`
        )
        .get();

      sendJson(req, res, 200, {
        items,
        summary: {
          totalProducts: Number(summaryRow?.totalProducts) || 0,
          publishedCount: Number(summaryRow?.publishedCount) || 0,
          hiddenCount: Number(summaryRow?.hiddenCount) || 0,
          lowStockCount: Number(summaryRow?.lowStockCount) || 0,
        },
        pagination,
      });
      return true;
    }

    if (method === 'POST') {
      const auth = requireAdmin(req, res, { requireCsrf: true });
      if (!auth) return true;

      const body = await readJsonBody(req);
      const name = cleanText(body.name, 160, 'Product name', { required: true, minLen: 2 });
      const category = cleanText(body.category, 80, 'Category', { required: true });
      const price = Number(body.price);
      const stock = Number(body.stock);

      if (!Number.isFinite(price) || price < 0 || price > 10_000_000) {
        throw new HttpError(400, 'Product price must be between 0 and 10,000,000.');
      }
      if (!Number.isInteger(stock) || stock < 0 || stock > 1_000_000) {
        throw new HttpError(400, 'Stock quantity must be a whole number (0 or greater).');
      }
      if (body.visibilityStatus !== undefined && !ALLOWED_VISIBILITY_STATUSES.has(String(body.visibilityStatus))) {
        throw new HttpError(400, 'Visibility status must be Published, Hidden, or Out of Stock.');
      }

      const specs = cleanSpecs(body.specs);
      const colors = cleanColors(body.colors);
      const brand = cleanText(body.brand ?? specs.brand ?? 'NIHAYA', 80, 'Brand') || 'NIHAYA';
      const description = cleanText(body.description, 3000, 'Description');
      const boxContents = cleanText(body.boxContents, 500, 'Box contents');
      const featured = body.featured ? 1 : 0;
      const { visibilityStatus, showOnWebsite } = normalizeVisibility(body.visibilityStatus, body.showOnWebsite, stock);

      const image = persistUploadedFile(body.image, 'prod');
      const gallery = persistGallery(body.gallery);
      const now = new Date().toISOString();
      const id = `PRD-${Date.now().toString().slice(-6)}${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

      db.prepare(
        `INSERT INTO products (
           id, name, slug, category, brand, description, box_contents,
           price, stock, sales, featured, show_on_website, visibility_status,
           image, gallery_json, colors_json, specs_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id, name, slugify(name), category, brand, description, boxContents,
        price, stock, featured, showOnWebsite, visibilityStatus,
        image, JSON.stringify(gallery), JSON.stringify(colors), JSON.stringify(specs), now, now
      );

      sendJson(req, res, 201, serializeProduct(db.prepare('SELECT * FROM products WHERE id = ?').get(id)));
      return true;
    }
  }

  // --------------------------------------------------------------------------
  // [SEARCH: PRODUCTS-CSV] GET /api/products/export
  // --------------------------------------------------------------------------
  if (method === 'GET' && pathname === '/api/products/export') {
    const auth = requireAdmin(req, res);
    if (!auth) return true;

    const { whereSql, params } = buildProductFilterSql(parsedUrl.searchParams);
    const rows = db
      .prepare(`SELECT * FROM products ${whereSql} ORDER BY LOWER(name) ASC`)
      .all(...params)
      .map(serializeProduct);

    sendCsv(
      req,
      res,
      `nihaya-inventory-${getLocalDateKey()}.csv`,
      ['Product ID', 'Name', 'Category', 'Brand', 'Price (PHP)', 'Stock', 'Sales', 'Visibility', 'Featured', 'Updated At'],
      rows.map((p) => [p.id, p.name, p.category, p.brand, p.price, p.stock, p.sales, p.visibilityStatus, p.featured ? 'Yes' : 'No', p.updatedAt])
    );
    return true;
  }

  // --------------------------------------------------------------------------
  // [SEARCH: ADMIN-PRODUCTS] PATCH /api/products/:id/visibility
  // --------------------------------------------------------------------------
  const prodVisMatch = pathname.match(/^\/api\/products\/([^/]+)\/visibility$/);
  if (method === 'PATCH' && prodVisMatch) {
    const auth = requireAdmin(req, res, { requireCsrf: true });
    if (!auth) return true;

    const id = decodeURIComponent(prodVisMatch[1]).slice(0, 64);
    const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
    if (!existing) throw new HttpError(404, 'Product not found.');

    const body = await readJsonBody(req);
    const requestedStatus = String(body.visibilityStatus || '').trim();
    if (requestedStatus && !ALLOWED_VISIBILITY_STATUSES.has(requestedStatus)) {
      throw new HttpError(400, 'Visibility status must be Published, Hidden, or Out of Stock.');
    }

    const { visibilityStatus, showOnWebsite } = normalizeVisibility(
      requestedStatus || existing.visibility_status,
      body.showOnWebsite,
      existing.stock
    );

    db.prepare('UPDATE products SET visibility_status = ?, show_on_website = ?, updated_at = ? WHERE id = ?').run(
      visibilityStatus,
      showOnWebsite,
      new Date().toISOString(),
      id
    );

    sendJson(req, res, 200, serializeProduct(db.prepare('SELECT * FROM products WHERE id = ?').get(id)));
    return true;
  }

  // --------------------------------------------------------------------------
  // [SEARCH: ADMIN-PRODUCTS] GET, PUT, DELETE /api/products/:id
  // --------------------------------------------------------------------------
  const prodIdMatch = pathname.match(/^\/api\/products\/([^/]+)$/);
  if (prodIdMatch) {
    const auth = requireAdmin(req, res, { requireCsrf: method !== 'GET' });
    if (!auth) return true;

    const id = decodeURIComponent(prodIdMatch[1]).slice(0, 64);
    const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
    if (!existing) throw new HttpError(404, 'Product not found.');

    if (method === 'GET') {
      sendJson(req, res, 200, serializeProduct(existing));
      return true;
    }

    if (method === 'PUT') {
      const body = await readJsonBody(req);
      const name = cleanText(body.name ?? existing.name, 160, 'Product name', { required: true, minLen: 2 });
      const category = cleanText(body.category ?? existing.category, 80, 'Category', { required: true });
      const price = body.price !== undefined ? Number(body.price) : existing.price;
      const stock = body.stock !== undefined ? Number(body.stock) : existing.stock;

      if (!Number.isFinite(price) || price < 0 || price > 10_000_000) {
        throw new HttpError(400, 'Product price must be between 0 and 10,000,000.');
      }
      if (!Number.isInteger(stock) || stock < 0 || stock > 1_000_000) {
        throw new HttpError(400, 'Stock quantity must be a whole number (0 or greater).');
      }
      if (body.visibilityStatus !== undefined && !ALLOWED_VISIBILITY_STATUSES.has(String(body.visibilityStatus))) {
        throw new HttpError(400, 'Visibility status must be Published, Hidden, or Out of Stock.');
      }

      const existingSpecs = safeJsonParse(existing.specs_json || '{}', {});
      const specs = body.specs !== undefined ? cleanSpecs(body.specs) : existingSpecs;
      const brand = cleanText(body.brand ?? specs.brand ?? existing.brand, 80, 'Brand') || 'NIHAYA';
      const description = body.description !== undefined ? cleanText(body.description, 3000, 'Description') : existing.description;
      const boxContents = body.boxContents !== undefined ? cleanText(body.boxContents, 500, 'Box contents') : existing.box_contents;
      const featured = body.featured !== undefined ? (body.featured ? 1 : 0) : existing.featured;

      // Auto-republish an Out of Stock item if admin just restocked it above 0
      const requestedVis = body.visibilityStatus !== undefined ? body.visibilityStatus : existing.visibility_status;
      const effectiveVis =
        existing.stock <= 0 && stock > 0 && existing.visibility_status === 'Out of Stock' && requestedVis === 'Out of Stock'
          ? 'Published'
          : requestedVis;
      const { visibilityStatus, showOnWebsite } = normalizeVisibility(
        effectiveVis,
        body.showOnWebsite !== undefined ? body.showOnWebsite : Boolean(existing.show_on_website),
        stock
      );

      const image = body.image !== undefined ? persistUploadedFile(body.image, 'prod') : existing.image;
      const prevGallery = safeJsonParse(existing.gallery_json || '[]', []);
      const nextGallery = body.gallery !== undefined ? persistGallery(body.gallery) : prevGallery;
      const colorsJson = body.colors !== undefined ? JSON.stringify(cleanColors(body.colors)) : existing.colors_json || '[]';

      db.prepare(
        `UPDATE products
         SET name = ?, slug = ?, category = ?, brand = ?, description = ?, box_contents = ?,
             price = ?, stock = ?, featured = ?, show_on_website = ?, visibility_status = ?,
             image = ?, gallery_json = ?, colors_json = ?, specs_json = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        name, slugify(name), category, brand, description, boxContents,
        price, stock, featured, showOnWebsite, visibilityStatus,
        image, JSON.stringify(nextGallery), colorsJson, JSON.stringify(specs), new Date().toISOString(), id
      );

      // Clean up replaced main or gallery image files from disk
      if (existing.image && existing.image !== image) deleteUploadIfUnused(existing.image);
      const nextGallerySet = new Set(nextGallery);
      for (const oldImg of prevGallery) {
        if (oldImg && !nextGallerySet.has(oldImg)) deleteUploadIfUnused(oldImg);
      }

      sendJson(req, res, 200, serializeProduct(db.prepare('SELECT * FROM products WHERE id = ?').get(id)));
      return true;
    }

    if (method === 'DELETE') {
      const oldGallery = safeJsonParse(existing.gallery_json || '[]', []);
      db.prepare('DELETE FROM products WHERE id = ?').run(id);
      if (existing.image) deleteUploadIfUnused(existing.image);
      for (const oldImg of oldGallery) {
        if (oldImg) deleteUploadIfUnused(oldImg);
      }
      sendJson(req, res, 200, { deleted: true, id });
      return true;
    }
  }

  return false;
}

module.exports = { handleProductRoutes };
