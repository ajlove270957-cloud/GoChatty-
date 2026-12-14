require('dotenv').config();
const http = require('http');
const fs = require('fs');
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const { Server } = require('socket.io');
const { rateLimit } = require('express-rate-limit');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false });
const isProduction = process.env.NODE_ENV === 'production';
if (isProduction && !process.env.SESSION_SECRET) throw new Error('SESSION_SECRET is required in production');
app.set('trust proxy', process.env.TRUST_PROXY === '1' ? 1 : false);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '20kb' }));
app.use(express.urlencoded({ extended: false, limit: '20kb' }));
const sessionMiddleware = session({
  store: new PgSession({ pool, createTableIfMissing: true }),
  secret: process.env.SESSION_SECRET || 'local-development-secret-change-this',
  resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: isProduction, maxAge: 1000 * 60 * 60 * 24 * 7 }
});
app.use(sessionMiddleware);
io.engine.use(sessionMiddleware);
app.use('/api', rateLimit({ windowMs: 15 * 60 * 1000, limit: 180, standardHeaders: 'draft-7', legacyHeaders: false }));
app.use(express.static('public'));

const safeUser = u => ({ id: u.id, username: u.username, bio: u.bio || '', createdAt: u.created_at });
const requireAuth = (req,res,next) => req.session.userId ? next() : res.status(401).json({ error: 'Please log in first.' });
const validUsername = s => /^[a-zA-Z0-9_]{3,24}$/.test(s);
const isAdult = dob => { const d = new Date(`${dob}T00:00:00Z`); if (!dob || Number.isNaN(d.getTime())) return false; const now = new Date(); let age = now.getUTCFullYear()-d.getUTCFullYear(); const m=now.getUTCMonth()-d.getUTCMonth(); if(m<0 || (m===0 && now.getUTCDate()<d.getUTCDate())) age--; return age>=18 && d < now; };

app.get('/api/health', (req,res) => res.json({ ok: true, service: 'GoChatty' }));
app.get('/api/me', async (req,res) => {
  if (!req.session.userId) return res.json({ user: null });
  const { rows } = await pool.query('SELECT id,username,bio,created_at FROM users WHERE id=$1', [req.session.userId]);
  if (!rows[0]) { req.session.destroy(()=>{}); return res.json({user:null}); }
  res.json({ user: safeUser(rows[0]) });
});
app.post('/api/register', rateLimit({ windowMs: 60*60*1000, limit: 8 }), async (req,res) => {
  try {
    const username=String(req.body.username||'').trim(); const email=String(req.body.email||'').trim().toLowerCase(); const password=String(req.body.password||''); const dob=String(req.body.dob||''); const accepted=req.body.acceptedAdult === true;
    if (!accepted || !isAdult(dob)) return res.status(400).json({error:'You must be 18 or over and confirm that you meet the age requirement.'});
    if (!validUsername(username)) return res.status(400).json({error:'Username must be 3–24 characters using letters, numbers or underscores.'});
    if (!/^\S+@\S+\.\S+$/.test(email) || email.length>255) return res.status(400).json({error:'Enter a valid email address.'});
    if (password.length<10 || password.length>72) return res.status(400).json({error:'Password must be at least 10 characters.'});
    const hash=await bcrypt.hash(password,12);
    const { rows }=await pool.query('INSERT INTO users(username,email,password_hash,date_of_birth) VALUES($1,$2,$3,$4) RETURNING id,username,bio,created_at',[username,email,hash,dob]);
    req.session.userId=rows[0].id; res.status(201).json({user:safeUser(rows[0])});
  } catch(e) { if(e.code==='23505') return res.status(409).json({error:'That username or email is already registered.'}); console.error(e); res.status(500).json({error:'Could not create your account.'}); }
});
app.post('/api/login', rateLimit({windowMs:15*60*1000,limit:10}), async(req,res)=>{
  const login=String(req.body.login||'').trim(); const password=String(req.body.password||'');
  const {rows}=await pool.query('SELECT * FROM users WHERE lower(username)=lower($1) OR email=$1 LIMIT 1',[login.toLowerCase()]);
  if(!rows[0] || !(await bcrypt.compare(password,rows[0].password_hash))) return res.status(401).json({error:'Incorrect login details.'});
  req.session.regenerate(err=>{ if(err) return res.status(500).json({error:'Could not start your session.'}); req.session.userId=rows[0].id; res.json({user:safeUser(rows[0])}); });
});
app.post('/api/logout',(req,res)=>req.session.destroy(()=>{res.clearCookie('connect.sid');res.json({ok:true});}));
app.get('/api/rooms', async(req,res)=>{ const {rows}=await pool.query('SELECT id,slug,name,description,category,tier,accent FROM rooms ORDER BY id'); res.json({rooms:rows}); });
app.get('/api/rooms/:slug/messages', requireAuth, async(req,res)=>{
  const room=await pool.query('SELECT id FROM rooms WHERE slug=$1',[req.params.slug]); if(!room.rows[0]) return res.status(404).json({error:'Room not found.'});
  const {rows}=await pool.query('SELECT m.id,m.body,m.created_at,u.username FROM messages m JOIN users u ON u.id=m.user_id WHERE m.room_id=$1 ORDER BY m.id DESC LIMIT 60',[room.rows[0].id]); res.json({messages:rows.reverse()});
});
app.post('/api/messages/:id/report', requireAuth, async(req,res)=>{
  const id=Number(req.params.id); const reason=String(req.body.reason||'').slice(0,80); const details=String(req.body.details||'').slice(0,500);
  if(!Number.isInteger(id)||!reason) return res.status(400).json({error:'Choose a report reason.'});
  await pool.query('INSERT INTO reports(reporter_id,message_id,reason,details) VALUES($1,$2,$3,$4)',[req.session.userId,id,reason,details]); res.status(201).json({ok:true});
});
app.post('/api/users/:id/block', requireAuth, async(req,res)=>{
  const target=Number(req.params.id); if(!Number.isInteger(target)||target===Number(req.session.userId)) return res.status(400).json({error:'Invalid member.'});
  await pool.query('INSERT INTO blocks(blocker_id,blocked_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[req.session.userId,target]); res.json({ok:true});
});
app.put('/api/profile', requireAuth, async(req,res)=>{
  const bio=String(req.body.bio||'').trim().slice(0,240); const {rows}=await pool.query('UPDATE users SET bio=$1 WHERE id=$2 RETURNING id,username,bio,created_at',[bio,req.session.userId]); res.json({user:safeUser(rows[0])});
});

const online = new Map();
io.use((socket,next)=> socket.request.session?.userId ? next() : next(new Error('Please log in to chat.')));
io.on('connection', socket=>{
  const userId=socket.request.session.userId;
  socket.on('room:join', async slug=>{
    if(typeof slug!=='string'||slug.length>60) return;
    const {rows}=await pool.query('SELECT id,name FROM rooms WHERE slug=$1',[slug]); if(!rows[0]) return;
    for(const r of socket.rooms) if(r.startsWith('room:')) socket.leave(r);
    socket.join(`room:${slug}`); socket.data.roomId=rows[0].id; socket.data.slug=slug;
    const count=io.sockets.adapter.rooms.get(`room:${slug}`)?.size||0; io.to(`room:${slug}`).emit('room:online',{count});
  });
  socket.on('message:send', async payload=>{
    try {
      if(!socket.data.roomId || typeof payload?.body!=='string') return;
      const body=payload.body.trim(); if(!body || body.length>1000) return;
      const {rows:blocked}=await pool.query('SELECT blocker_id FROM blocks WHERE blocked_id=$1 AND blocker_id IN (SELECT blocked_id FROM blocks WHERE blocker_id=$2)',[userId,userId]);
      const {rows}=await pool.query('INSERT INTO messages(room_id,user_id,body) VALUES($1,$2,$3) RETURNING id,body,created_at',[socket.data.roomId,userId,body]);
      const {rows:u}=await pool.query('SELECT username FROM users WHERE id=$1',[userId]);
      io.to(`room:${socket.data.slug}`).emit('message:new',{...rows[0],username:u[0].username});
    } catch(e){ console.error('socket message error',e); socket.emit('chat:error','Message could not be sent.'); }
  });
  socket.on('disconnect',()=>{ if(socket.data.slug){const count=Math.max(0,(io.sockets.adapter.rooms.get(`room:${socket.data.slug}`)?.size||1)-1); io.to(`room:${socket.data.slug}`).emit('room:online',{count});} });
});

const port=process.env.PORT||3000;
async function start(){
  await pool.query(fs.readFileSync(path.join(__dirname,'schema.sql'),'utf8'));
    await pool.query(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'member';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS membership TEXT NOT NULL DEFAULT 'Free';
    UPDATE users SET role='owner', membership='Gold' WHERE lower(username)='ajlove';
  `);
  server.listen(port,'0.0.0.0',()=>console.log(`GoChatty running on ${port}`));
}
start().catch(err=>{console.error('Startup failed:',err);process.exit(1)});
