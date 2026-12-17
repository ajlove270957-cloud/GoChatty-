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
// moderation rules go here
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
  if(rows[0].is_suspended) return res.status(403).json({error:'This account is currently suspended.'});
  req.session.regenerate(err=>{ if(err) return res.status(500).json({error:'Could not start your session.'}); req.session.userId=rows[0].id; res.json({user:safeUser(rows[0])}); });
});
app.post('/api/logout',(req,res)=>req.session.destroy(()=>{res.clearCookie('connect.sid');res.json({ok:true});}));
app.get('/api/rooms', async(req,res)=>{ const {rows}=await pool.query('SELECT id,slug,name,description,category,tier,accent FROM rooms ORDER BY id'); res.json({rooms:rows}); });
// Room moderation: Owner has global authority; assigned admins are limited to their room.
async function isSiteOwner(userId) {
  if (!process.env.OWNER_EMAIL) return false;
  const q = await pool.query('SELECT email FROM users WHERE id=$1',[userId]);
  return !!q.rows[0] && q.rows[0].email.toLowerCase() === process.env.OWNER_EMAIL.trim().toLowerCase();
}
async function canModerateRoom(userId, roomId) {
  if (await isSiteOwner(userId)) return true;
  const q = await pool.query('SELECT 1 FROM room_admins WHERE room_id=$1 AND user_id=$2',[roomId,userId]);
  return !!q.rows[0];
}
async function roomAndTarget(slug,targetId) {
  const [r,u]=await Promise.all([pool.query('SELECT id,slug FROM rooms WHERE slug=$1',[slug]),pool.query('SELECT id,username,email FROM users WHERE id=$1',[targetId])]);
  return {room:r.rows[0],target:u.rows[0]};
}
app.get('/api/rooms/:slug/moderation/status', requireAuth, async(req,res)=>{
  const r=await pool.query('SELECT id FROM rooms WHERE slug=$1',[req.params.slug]);
  if(!r.rows[0]) return res.status(404).json({error:'Room not found.'});
  res.json({canModerate:await canModerateRoom(req.session.userId,r.rows[0].id)});
});
app.get('/api/rooms/:slug/moderation/members', requireAuth, async(req,res)=>{
  const r=await pool.query('SELECT id FROM rooms WHERE slug=$1',[req.params.slug]);
  if(!r.rows[0]) return res.status(404).json({error:'Room not found.'});
  if(!(await canModerateRoom(req.session.userId,r.rows[0].id))) return res.status(403).json({error:'Moderator access required.'});
  const term=String(req.query.search||'').trim().slice(0,24);
  if(!term) return res.json({members:[]});
  const q=await pool.query('SELECT id,username FROM users WHERE lower(username)=lower($1) AND id<>$2 LIMIT 1',[term,req.session.userId]);
  res.json({members:q.rows});
});
app.post('/api/rooms/:slug/moderation/:action', requireAuth, async(req,res)=>{
  try {
    const action=String(req.params.action), targetId=Number(req.body.userId), reason=String(req.body.reason||'').trim().slice(0,240);
    if(!['mute','kick','ban'].includes(action)||!Number.isSafeInteger(targetId)||targetId<=0) return res.status(400).json({error:'Invalid moderation request.'});
    const {room,target}=await roomAndTarget(req.params.slug,targetId);
    if(!room||!target) return res.status(404).json({error:'Room or member not found.'});
    if(!(await canModerateRoom(req.session.userId,room.id))) return res.status(403).json({error:'Only this room’s admins or the site owner can do that.'});
    if(targetId===Number(req.session.userId)) return res.status(400).json({error:'You cannot moderate yourself.'});
    if(!(await isSiteOwner(req.session.userId)) && await isSiteOwner(targetId)) return res.status(403).json({error:'Room admins cannot moderate the site owner.'});
    if(action==='mute') {
      const minutes=Math.max(1,Math.min(10080,Number(req.body.minutes)||10));
      await pool.query(`INSERT INTO room_mutes(room_id,user_id,expires_at,reason,created_by) VALUES($1,$2,NOW()+($3||' minutes')::interval,$4,$5) ON CONFLICT(room_id,user_id) DO UPDATE SET expires_at=EXCLUDED.expires_at,reason=EXCLUDED.reason,created_by=EXCLUDED.created_by,created_at=NOW()`,[room.id,targetId,String(minutes),reason,req.session.userId]);
    } else if(action==='ban') {
      await pool.query('INSERT INTO room_bans(room_id,user_id,reason,created_by) VALUES($1,$2,$3,$4) ON CONFLICT(room_id,user_id) DO UPDATE SET reason=EXCLUDED.reason,created_by=EXCLUDED.created_by,created_at=NOW()',[room.id,targetId,reason,req.session.userId]);
      for(const sock of io.sockets.sockets.values()) if(Number(sock.request.session.userId)===targetId && sock.data.slug===room.slug){sock.emit('room:removed',{reason:'You have been banned from this room.'});sock.leave(`room:${room.slug}`);sock.data.slug=null;sock.data.roomId=null;}
    } else {
      const minutes=Math.max(1,Math.min(1440,Number(req.body.minutes)||5));
      await pool.query(`INSERT INTO room_kicks(room_id,user_id,expires_at,reason,created_by) VALUES($1,$2,NOW()+($3||' minutes')::interval,$4,$5) ON CONFLICT(room_id,user_id) DO UPDATE SET expires_at=EXCLUDED.expires_at,reason=EXCLUDED.reason,created_by=EXCLUDED.created_by,created_at=NOW()`,[room.id,targetId,String(minutes),reason,req.session.userId]);
      for(const sock of io.sockets.sockets.values()) if(Number(sock.request.session.userId)===targetId && sock.data.slug===room.slug){sock.emit('room:removed',{reason:'You have been removed from this room temporarily.'});sock.leave(`room:${room.slug}`);sock.data.slug=null;sock.data.roomId=null;}
    }
    res.json({ok:true,action,username:target.username});
  } catch(e){console.error('moderation action failed',e);res.status(500).json({error:'Moderation action could not be completed.'});}
});
app.delete('/api/rooms/:slug/moderation/messages/:messageId', requireAuth, async(req,res)=>{
  try { const room=await pool.query('SELECT id FROM rooms WHERE slug=$1',[req.params.slug]); const id=Number(req.params.messageId);
    if(!room.rows[0]||!Number.isSafeInteger(id)) return res.status(404).json({error:'Room or message not found.'});
    if(!(await canModerateRoom(req.session.userId,room.rows[0].id))) return res.status(403).json({error:'Moderator access required.'});
    const q=await pool.query('DELETE FROM messages WHERE id=$1 AND room_id=$2 RETURNING id',[id,room.rows[0].id]);
    if(!q.rowCount) return res.status(404).json({error:'Message not found.'});
    io.to(`room:${req.params.slug}`).emit('message:deleted',{id}); res.json({ok:true});
  } catch(e){console.error(e);res.status(500).json({error:'Could not delete message.'});}
});

app.get('/api/rooms/:slug/messages', requireAuth, async(req,res)=>{
  const room=await pool.query('SELECT id FROM rooms WHERE slug=$1',[req.params.slug]); if(!room.rows[0]) return res.status(404).json({error:'Room not found.'});
  const {rows}=await pool.query('SELECT m.id,m.user_id,m.body,m.created_at,u.username FROM messages m JOIN users u ON u.id=m.user_id WHERE m.room_id=$1 ORDER BY m.id DESC LIMIT 60',[room.rows[0].id]); res.json({messages:rows.reverse()});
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


// Owner-only console. Set OWNER_EMAIL in the hosting environment to the email
// address of the account that should control the whole site.
const requireOwner = async (req, res, next) => {
  if (!req.session.userId) return res.status(401).json({ error: 'Please log in first.' });
  if (!process.env.OWNER_EMAIL) return res.status(503).json({ error: 'Owner console is not configured yet.' });
  try {
    const { rows } = await pool.query('SELECT email FROM users WHERE id=$1', [req.session.userId]);
    if (!rows[0] || rows[0].email.toLowerCase() !== process.env.OWNER_EMAIL.trim().toLowerCase()) {
      return res.status(403).json({ error: 'Owner access only.' });
    }
    next();
  } catch (e) { console.error(e); res.status(500).json({ error: 'Could not verify owner access.' }); }
};
app.get('/owner-console', requireOwner, (req,res) => res.sendFile(path.join(__dirname, 'private', 'admin.html')));
app.get('/api/owner/summary', requireOwner, async (req,res) => {
  const [users, rooms, reports, messages] = await Promise.all([
    pool.query('SELECT COUNT(*)::int AS count FROM users'),
    pool.query('SELECT COUNT(*)::int AS count FROM rooms'),
    pool.query("SELECT COUNT(*)::int AS count FROM reports WHERE status='open'"),
    pool.query('SELECT COUNT(*)::int AS count FROM messages')
  ]);
  res.json({ users: users.rows[0].count, rooms: rooms.rows[0].count, openReports: reports.rows[0].count, messages: messages.rows[0].count });
});
app.get('/api/owner/users', requireOwner, async (req,res) => {
  const {rows}=await pool.query('SELECT id,username,email,is_suspended,created_at FROM users WHERE id<>$1 ORDER BY created_at DESC LIMIT 200',[req.session.userId]);
  res.json({users:rows});
});
app.post('/api/owner/users/:id/suspension', requireOwner, async (req,res) => {
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id) || id===Number(req.session.userId)) return res.status(400).json({error:'Invalid member.'});
  const suspended=req.body.suspended===true;
  const {rows}=await pool.query('UPDATE users SET is_suspended=$1 WHERE id=$2 RETURNING id,username,is_suspended',[suspended,id]);
  if(!rows[0]) return res.status(404).json({error:'Member not found.'});
  res.json({user:rows[0]});
});
app.get('/api/owner/reports', requireOwner, async (req,res) => {
  const {rows}=await pool.query(`SELECT r.id,r.reason,r.details,r.status,r.created_at,
    reporter.username AS reporter, m.body AS message, author.username AS author
    FROM reports r JOIN users reporter ON reporter.id=r.reporter_id
    LEFT JOIN messages m ON m.id=r.message_id
    LEFT JOIN users author ON author.id=m.user_id
    ORDER BY r.created_at DESC LIMIT 200`);
  res.json({reports:rows});
});
app.patch('/api/owner/reports/:id', requireOwner, async (req,res) => {
  const id=Number(req.params.id), status=String(req.body.status||'');
  if(!Number.isSafeInteger(id) || !['open','reviewed','dismissed'].includes(status)) return res.status(400).json({error:'Invalid report update.'});
  const {rows}=await pool.query('UPDATE reports SET status=$1 WHERE id=$2 RETURNING id,status',[status,id]);
  if(!rows[0]) return res.status(404).json({error:'Report not found.'});
  res.json({report:rows[0]});
});
app.get('/api/owner/rooms', requireOwner, async (req,res) => {
  const {rows}=await pool.query('SELECT id,name,slug,category,tier FROM rooms ORDER BY id');
  res.json({rooms:rows});
});
app.patch('/api/owner/rooms/:id/tier', requireOwner, async (req,res) => {
  const id=Number(req.params.id), tier=String(req.body.tier||'');
  if(!Number.isSafeInteger(id) || !['Bronze','Silver','Gold'].includes(tier)) return res.status(400).json({error:'Choose a valid room tier.'});
  const {rows}=await pool.query('UPDATE rooms SET tier=$1 WHERE id=$2 RETURNING id,name,tier',[tier,id]);
  if(!rows[0]) return res.status(404).json({error:'Room not found.'});
  res.json({room:rows[0]});
});

// Owner-managed room admins. Assignments are scoped to one room at a time.
app.get('/api/owner/room-admins', requireOwner, async (req,res) => {
  const {rows}=await pool.query(`SELECT ra.room_id,ra.user_id,ra.created_at,
    r.name AS room_name,r.slug AS room_slug,u.username,u.email
    FROM room_admins ra JOIN rooms r ON r.id=ra.room_id JOIN users u ON u.id=ra.user_id
    ORDER BY r.name,u.username`);
  res.json({assignments:rows});
});
app.post('/api/owner/rooms/:id/admins', requireOwner, async (req,res) => {
  const roomId=Number(req.params.id), userId=Number(req.body.userId);
  if(!Number.isSafeInteger(roomId)||!Number.isSafeInteger(userId)||userId===Number(req.session.userId)) return res.status(400).json({error:'Choose a valid member and room.'});
  const [room,user]=await Promise.all([pool.query('SELECT id FROM rooms WHERE id=$1',[roomId]),pool.query('SELECT id,is_suspended FROM users WHERE id=$1',[userId])]);
  if(!room.rows[0]) return res.status(404).json({error:'Room not found.'});
  if(!user.rows[0]) return res.status(404).json({error:'Member not found.'});
  if(user.rows[0].is_suspended) return res.status(400).json({error:'A suspended member cannot be made a room admin.'});
  await pool.query('INSERT INTO room_admins(room_id,user_id,assigned_by) VALUES($1,$2,$3) ON CONFLICT(room_id,user_id) DO NOTHING',[roomId,userId,req.session.userId]);
  res.status(201).json({ok:true});
});
app.delete('/api/owner/rooms/:roomId/admins/:userId', requireOwner, async (req,res) => {
  const roomId=Number(req.params.roomId), userId=Number(req.params.userId);
  if(!Number.isSafeInteger(roomId)||!Number.isSafeInteger(userId)) return res.status(400).json({error:'Invalid room admin assignment.'});
  const {rowCount}=await pool.query('DELETE FROM room_admins WHERE room_id=$1 AND user_id=$2',[roomId,userId]);
  if(!rowCount) return res.status(404).json({error:'Room admin assignment not found.'});
  res.json({ok:true});
});

const online = new Map();
io.use(async (socket,next)=>{
  try {
    const userId=socket.request.session?.userId;
    if(!userId) return next(new Error('Please log in to chat.'));
    const {rows}=await pool.query('SELECT is_suspended FROM users WHERE id=$1',[userId]);
    if(!rows[0] || rows[0].is_suspended) return next(new Error('This account cannot access chat.'));
    next();
  } catch(e) { next(new Error('Could not verify your account.')); }
});
io.on('connection', socket=>{
  const userId=socket.request.session.userId;
  let lastMessageAt=0;
  socket.on('room:join', async slug=>{
    if(typeof slug!=='string'||slug.length>60) return;
    const {rows}=await pool.query('SELECT id,name FROM rooms WHERE slug=$1',[slug]); if(!rows[0]) return;
    const ban=await pool.query('SELECT 1 FROM room_bans WHERE room_id=$1 AND user_id=$2',[rows[0].id,userId]); if(ban.rows[0]) { socket.emit('room:removed',{reason:'You are banned from this room.'}); return; }
    const kick=await pool.query('SELECT expires_at FROM room_kicks WHERE room_id=$1 AND user_id=$2',[rows[0].id,userId]); if(kick.rows[0] && new Date(kick.rows[0].expires_at)>new Date()) { socket.emit('room:removed',{reason:'You have been temporarily removed from this room.'}); return; }
    if(kick.rows[0]) await pool.query('DELETE FROM room_kicks WHERE room_id=$1 AND user_id=$2',[rows[0].id,userId]);
    for(const r of socket.rooms) if(r.startsWith('room:')) socket.leave(r);
    socket.join(`room:${slug}`); socket.data.roomId=rows[0].id; socket.data.slug=slug;
    const count=io.sockets.adapter.rooms.get(`room:${slug}`)?.size||0; io.to(`room:${slug}`).emit('room:online',{count});
  });
  socket.on('message:send', async payload=>{
    try {
      if(!socket.data.roomId || typeof payload?.body!=='string') return;
      const now=Date.now(); if(now-lastMessageAt<700){socket.emit('chat:error','Please slow down before sending another message.');return;} lastMessageAt=now;
      const body=payload.body.trim(); if(!body || body.length>1000) return;
      const muted=await pool.query('SELECT expires_at FROM room_mutes WHERE room_id=$1 AND user_id=$2',[socket.data.roomId,userId]); if(muted.rows[0] && new Date(muted.rows[0].expires_at)>new Date()){socket.emit('chat:error','You are muted in this room until '+new Date(muted.rows[0].expires_at).toLocaleString()+'.');return;} if(muted.rows[0]) await pool.query('DELETE FROM room_mutes WHERE room_id=$1 AND user_id=$2',[socket.data.roomId,userId]);
      const {rows}=await pool.query('INSERT INTO messages(room_id,user_id,body) VALUES($1,$2,$3) RETURNING id,body,created_at',[socket.data.roomId,userId,body]);
      const {rows:u}=await pool.query('SELECT username FROM users WHERE id=$1',[userId]);
      io.to(`room:${socket.data.slug}`).emit('message:new',{...rows[0],user_id:userId,username:u[0].username});
    } catch(e){ console.error('socket message error',e); socket.emit('chat:error','Message could not be sent.'); }
  });
  socket.on('disconnect',()=>{ if(socket.data.slug){const count=Math.max(0,(io.sockets.adapter.rooms.get(`room:${socket.data.slug}`)?.size||1)-1); io.to(`room:${socket.data.slug}`).emit('room:online',{count});} });
});

const port=process.env.PORT||3000;
async function start(){
  await pool.query(fs.readFileSync(path.join(__dirname,'schema.sql'),'utf8'));
  server.listen(port,'0.0.0.0',()=>console.log(`GoChatty running on ${port}`));
}
start().catch(err=>{console.error('Startup failed:',err);process.exit(1)});
