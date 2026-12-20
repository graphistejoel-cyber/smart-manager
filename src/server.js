if (process.env.CF_WORKER !== '1') require('dotenv').config();
const express = require('express');
const crypto = require('node:crypto');
const { constantTimeSecretEqual, hashOrderPayload } = require('./shop-security');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { query, pool, databaseContext } = require('./db');
const { sign, requireAuth, allow, isAuthConfigured } = require('./auth');
const { normalizeStaffPhone } = require('./identity');
const { audit } = require('./audit');
const { queueOrderSms, sendSms } = require('./sms');
const { PROVIDERS, normalizeProvider, getProviderConfig, verifySignature, parseWebhook } = require('./payment-adapters');
const DUMMY_PASSWORD_HASH='$2a$12$lesg6k2X5Mdh/m1Dk1/TgOvhUyHyQGAneAIJrAfxJvEBUHLcNVrnu';
const app = express();
// Express 4 ne capture pas les rejets de promesses des gestionnaires async :
// une erreur SQL (ex. UUID invalide) faisait planter le processus ou laissait la
// requête sans réponse. Chaque gestionnaire de route est donc enveloppé pour
// transmettre l'erreur au middleware d'erreur central.
for (const method of ['get','post','put','patch','delete']) {
 const original = app[method].bind(app);
 app[method] = (path, ...handlers) => handlers.length === 0 ? original(path) : original(path, ...handlers.map((h) =>
  typeof h === 'function' && h.length < 4
   ? (req, res, next) => { try { Promise.resolve(h(req, res, next)).catch(next); } catch (error) { next(error); } }
   : h));
}
// Sur Workers, l'adresse réelle du client est fournie par Cloudflare. Sans cela,
// la limitation de débit et le journal d'audit verraient une adresse interne.
if (process.env.CF_WORKER === '1') {
 app.use((req,_res,next)=>{const ip=req.get('cf-connecting-ip');if(ip)Object.defineProperty(req,'ip',{value:ip,configurable:true});next();});
}
// express-rate-limit démarre un setInterval dès sa création : interdit en portée globale
// sous Cloudflare Workers (le Worker ne démarrait pas). Le limiteur est donc créé à la 1re requête.
const limiter=(windowMs,limit)=>{let real;return (req,res,next)=>{real=real||rateLimit({windowMs,limit,standardHeaders:true,legacyHeaders:false,validate:{xForwardedForHeader:false,trustProxy:false,creationStack:false}});return real(req,res,next);};};
// Échec fermé : sans JWT_SECRET suffisant, aucune route API n'est servie.
let configWarned=false;
app.use('/api',(_req,res,next)=>{if(isAuthConfigured())return next();if(!configWarned){configWarned=true;console.error('JWT_SECRET absent ou inférieur à 32 caractères : API désactivée.');}res.status(503).json({error:'Configuration serveur incomplète'});});
app.use(helmet({contentSecurityPolicy:false}));
app.use((_req,res,next)=>{res.setHeader('X-Robots-Tag','noindex, nofollow, noarchive');next();});
const origins = (process.env.CORS_ORIGINS || '').split(',').map(x=>x.trim()).filter(Boolean);
// Même origine (interface servie par le même Worker) toujours acceptée ; autres origines uniquement si listées.
// Une origine refusée ne reçoit simplement aucun en-tête CORS (le navigateur bloque) au lieu d'une erreur 500.
app.use(cors((req,cb)=>{const origin=req.get('Origin');const host=req.get('Host');const same=Boolean(origin&&host&&(origin===`https://${host}`||origin===`http://${host}`));cb(null,{origin:Boolean(origin)&&(same||origins.includes(origin))});}));
// One PostgreSQL client per request; Hyperdrive handles database-side pooling.
app.use('/api', databaseContext);
// Les webhooks utilisent les octets bruts pour vérifier exactement la signature HMAC.
app.post('/api/webhooks/payments/:provider', express.raw({type:'application/json',limit:'256kb'}), limiter(15*60*1000,300), async (req,res)=>{
 const provider=normalizeProvider(req.params.provider);
 let config,event;
 try { config=getProviderConfig(provider); } catch { return res.status(404).json({error:'Prestataire non pris en charge'}); }
 if(!config.secret || !config.beneficiary) return res.status(503).json({error:'Webhook prestataire non configuré'});
 if(!verifySignature(req.body,req.headers['x-sm-signature'],config.secret)) return res.status(401).json({error:'Signature webhook invalide'});
 try { event=parseWebhook(req.body); } catch(e) { return res.status(400).json({error:e.message}); }
 if(String(event.beneficiary)!==String(config.beneficiary)) return res.status(409).json({error:'Bénéficiaire du paiement non conforme'});
 const client=await pool.connect();
 try {
  await client.query('BEGIN');
  const duplicate=await client.query('INSERT INTO payment_webhook_events(provider,event_id,event_type,payload) VALUES($1,$2,$3,$4) ON CONFLICT(provider,event_id) DO NOTHING RETURNING id',[provider,String(event.event_id),event.event_type,JSON.stringify(event)]);
  if(!duplicate.rowCount){await client.query('COMMIT');return res.json({received:true,duplicate:true});}
  const pr=await client.query('SELECT p.*,o.total order_total,o.currency order_currency,o.status order_status FROM payments p JOIN orders o ON o.id=p.order_id WHERE p.merchant_reference=$1 AND p.provider=$2 FOR UPDATE OF p,o',[String(event.merchant_reference),provider]);
  if(!pr.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Tentative de paiement introuvable'});}
  const payment=pr.rows[0];
  if(Number(payment.amount)!==event.amount || Number(payment.order_total)!==event.amount || payment.currency!==event.currency || payment.order_currency!==event.currency){await client.query('ROLLBACK');return res.status(409).json({error:'Montant ou devise ne correspondant pas à la commande'});}
  if(payment.provider_reference && payment.provider_reference!==String(event.transaction_reference)){await client.query('ROLLBACK');return res.status(409).json({error:'Référence de transaction déjà différente'});}
  if(payment.status==='REFUNDED' || (payment.status==='CASH_ACCEPTED' && event.event_type!=='payment.refunded')){await client.query('ROLLBACK');return res.status(409).json({error:'Paiement déjà clôturé'});}
  const nextStatus=event.event_type==='payment.succeeded'?'PROVIDER_CONFIRMED':event.event_type==='payment.failed'?'FAILED':'REFUNDED';
  if(event.event_type==='payment.refunded' && payment.status!=='CASH_ACCEPTED'){await client.query('ROLLBACK');return res.status(409).json({error:'Seul un paiement accepté peut être remboursé'});}
  await client.query(`UPDATE payments SET provider_reference=$1,status=$2::varchar,provider_payload=$3,verified_at=CASE WHEN $2::varchar='PROVIDER_CONFIRMED' THEN now() ELSE verified_at END WHERE id=$4`,[String(event.transaction_reference),nextStatus,JSON.stringify(event),payment.id]);
  if(nextStatus==='PROVIDER_CONFIRMED') await client.query("UPDATE orders SET status='PAYMENT_REVIEW',updated_at=now() WHERE id=$1 AND status IN ('PAYMENT_PENDING','PAYMENT_REVIEW')",[payment.order_id]);
  await client.query('UPDATE payment_webhook_events SET processed_at=now(),payment_id=$3 WHERE provider=$1 AND event_id=$2',[provider,String(event.event_id),payment.id]);
  await client.query('INSERT INTO activity_logs(actor_label,action,entity_type,entity_id,details,ip_address) VALUES($1,$2,$3,$4,$5,$6)',[`${provider} webhook`,'PAYMENT_PROVIDER_EVENT','PAYMENT',payment.id,JSON.stringify({event_id:event.event_id,event_type:event.event_type,status:nextStatus}),req.ip]);
  await client.query('COMMIT');
  res.json({received:true,duplicate:false,payment_id:payment.id,status:nextStatus});
 } catch(e) { await client.query('ROLLBACK'); console.error('Webhook paiement:',e.message); res.status(500).json({error:'Traitement du webhook impossible'}); }
 finally { client.release(); }
});
app.use(express.json({limit:'1mb'}));
app.use('/api', (req,res,next)=>{res.setHeader('Cache-Control','no-store');next();});
app.use('/api', limiter(15*60*1000,300));
if (process.env.CF_WORKER !== '1') app.use(express.static(require('path').join(__dirname,'../public')));
app.get('/api/health', async (_req,res)=>{ try { await query('SELECT 1'); res.json({status:'ok',service:'SMART MANAGER API'}); } catch { res.status(503).json({status:'database_unavailable'}); } });
app.post('/api/auth/login', limiter(15*60*1000,10), async (req,res)=>{
 try {
  const body=z.object({identifier:z.string().trim().min(3).max(190),password:z.string().min(8).max(200)}).parse(req.body);
  const isEmail=body.identifier.includes('@');
  const identifier=isEmail?body.identifier.toLowerCase():normalizeStaffPhone(body.identifier);
  const r=isEmail
    ? await query('SELECT * FROM users WHERE lower(email)=lower($1)',[identifier])
    : await query("SELECT * FROM users WHERE regexp_replace(phone, '[^0-9+]', '', 'g')=$1",[identifier]);
  const hashToCheck=r.rowCount?r.rows[0].password_hash:DUMMY_PASSWORD_HASH;
  const passwordOk=await bcrypt.compare(body.password,hashToCheck);
  if(!r.rowCount || !r.rows[0].active || !passwordOk) return res.status(401).json({error:'Identifiant ou mot de passe incorrect'});
  const u=r.rows[0]; const user={id:u.id,full_name:u.full_name,email:u.email,phone:u.phone,role:u.role,token_version:u.token_version}; await audit({user,ip:req.ip},'LOGIN','USER',u.id); res.json({token:sign(user),user});
 } catch(e){res.status(400).json({error:e.code==='INVALID_PHONE'?e.message:e.errors?.[0]?.message || 'Requête invalide'});}
});
app.get('/api/me',requireAuth,(req,res)=>res.json({user:req.user}));
app.post('/api/users',requireAuth,allow('DIRECTOR'),async(req,res)=>{
 try {
  const b=z.object({full_name:z.string().trim().min(2).max(140),email:z.union([z.string().trim().email().max(190),z.literal('')]).optional(),phone:z.string().trim().max(40).optional(),password:z.string().min(12).max(200),role:z.enum(['DIRECTOR','CASHIER','ORDERS','DELIVERY'])}).refine(v=>Boolean((v.email||'').trim() || (v.phone||'').trim()),{message:'Renseigner une adresse e-mail ou un numéro de téléphone'}).parse(req.body);
  const phone=normalizeStaffPhone(b.phone); const email=(b.email||'').trim().toLowerCase()||null;
  const hash=await bcrypt.hash(b.password,12); const r=await query('INSERT INTO users(full_name,email,phone,password_hash,role) VALUES($1,$2,$3,$4,$5) RETURNING id,full_name,email,phone,role,active,created_at',[b.full_name,email,phone,hash,b.role]); await audit(req,'USER_CREATED','USER',r.rows[0].id,{role:b.role,login_methods:[email?'email':null,phone?'phone':null].filter(Boolean)});res.status(201).json({user:r.rows[0]});
 }catch(e){res.status(400).json({error:e.code==='23505'?'Adresse e-mail ou téléphone déjà utilisé':e.code==='INVALID_PHONE'?e.message:e.errors?.[0]?.message||'Création impossible'});}
});
app.get('/api/users',requireAuth,allow('DIRECTOR'),async(_req,res)=>{const r=await query('SELECT id,full_name,email,phone,role,active,created_at FROM users ORDER BY created_at DESC');res.json({users:r.rows});});
app.patch('/api/users/:id',requireAuth,allow('DIRECTOR'),async(req,res)=>{
 const schema=z.object({
  full_name:z.string().trim().min(2).max(140).optional(),
  email:z.union([z.string().trim().email().max(190),z.literal(''),z.null()]).optional(),
  phone:z.string().trim().max(40).nullable().optional(),
  role:z.enum(['DIRECTOR','CASHIER','ORDERS','DELIVERY']).optional(),
  active:z.boolean().optional(),
  password:z.string().min(12).max(200).optional()
 }).refine(v=>Object.keys(v).length>0,{message:'Aucune modification fournie'});
 let b;
 try { b=schema.parse(req.body); }
 catch(e){ return res.status(400).json({error:e.errors?.[0]?.message||'Données invalides'}); }
 const client=await pool.connect();
 try {
  await client.query('BEGIN');
  await client.query('SELECT pg_advisory_xact_lock(771122)');
  const target=await client.query('SELECT * FROM users WHERE id=$1 FOR UPDATE',[req.params.id]);
  if(!target.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Utilisateur introuvable'});}
  const current=target.rows[0], nextRole=b.role||current.role;
  const nextActive=b.active===undefined?current.active:b.active;
  if(current.role==='DIRECTOR' && current.active && (nextRole!=='DIRECTOR' || !nextActive)){
   const count=await client.query("SELECT COUNT(*)::int n FROM users WHERE role='DIRECTOR' AND active=true");
   if(Number(count.rows[0].n)<=1){
    await client.query('ROLLBACK');
    return res.status(409).json({error:'Impossible de modifier ou désactiver le dernier compte directeur actif.'});
   }
  }
  const name=b.full_name??current.full_name, email=b.email===undefined?current.email:((b.email||'').trim().toLowerCase()||null);
  const phone=b.phone===undefined?current.phone:normalizeStaffPhone(b.phone);
  if(!email && !phone){await client.query('ROLLBACK');return res.status(400).json({error:'Chaque compte doit conserver au moins un identifiant : e-mail ou téléphone.'});}
  const passwordHash=b.password?await bcrypt.hash(b.password,12):current.password_hash;
  const revoke=b.password!==undefined || (b.active===false && current.active) ||
   (b.role!==undefined && b.role!==current.role);
  const updated=await client.query(
   `UPDATE users SET full_name=$1,email=$2,phone=$3,role=$4,active=$5,password_hash=$6,
    token_version=token_version+$7,updated_at=now()
    WHERE id=$8 RETURNING id,full_name,email,phone,role,active,created_at,updated_at,token_version`,
   [name,email,phone,nextRole,nextActive,passwordHash,revoke?1:0,req.params.id]
  );
  await client.query(
   `INSERT INTO activity_logs(actor_id,actor_label,action,entity_type,entity_id,details,ip_address)
    VALUES($1,$2,'USER_UPDATED','USER',$3,$4,$5)`,
   [req.user.id,req.user.full_name,req.params.id,JSON.stringify({
    changed_fields:Object.keys(b).filter(k=>k!=='password'),
    password_reset:b.password!==undefined,sessions_revoked:revoke
   }),req.ip]
  );
  await client.query('COMMIT');
  res.json({user:updated.rows[0],sessions_revoked:revoke});
 } catch(e) {
  await client.query('ROLLBACK');
  res.status(400).json({error:e.code==='23505'?'Adresse e-mail ou téléphone déjà utilisé':e.code==='INVALID_PHONE'?e.message:e.errors?.[0]?.message||'Modification impossible'});
 } finally { client.release(); }
});
const orderSchema=z.object({customer:z.object({full_name:z.string().trim().min(2).max(160),phone:z.string().trim().min(6).max(40),city:z.string().max(100).optional().default(''),address:z.string().max(2000).optional().default('')}),items:z.array(z.object({product_ref:z.string().max(100).optional(),product_name:z.string().trim().min(1).max(180),quantity:z.number().int().positive().max(10000),unit_price:z.number().int().nonnegative().max(100000000)})).min(1).max(100),delivery_fee:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(0),payment_method:z.string().max(50).optional(),delivery_notes:z.string().max(2000).optional()});
async function createOrder(req,res,source){
 const b=orderSchema.parse(req.body);
 let subtotal=0;
 for(const item of b.items){const line=item.quantity*item.unit_price;if(!Number.isSafeInteger(line)||!Number.isSafeInteger(subtotal+line))throw new Error('Montant de commande hors limites');subtotal+=line;}
 const total=subtotal+b.delivery_fee;if(!Number.isSafeInteger(total))throw new Error('Montant total hors limites');
 const idempotencyKey=source==='SHOP'?req.get('Idempotency-Key'):null;
 const requestHash=hashOrderPayload(b);
 const client=await pool.connect(); try {await client.query('BEGIN');
 if(source==='SHOP'){
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`shop-order:${idempotencyKey}`]);
  const prior=await client.query('SELECT request_hash,response FROM shop_order_idempotency WHERE idempotency_key=$1',[idempotencyKey]);
  if(prior.rowCount){
   await client.query('ROLLBACK');
   if(prior.rows[0].request_hash!==requestHash)return res.status(409).json({error:'Cette clé Idempotency-Key a déjà été utilisée pour une autre commande'});
   return res.status(200).json({...prior.rows[0].response,idempotent_replay:true});
  }
 }
 let cr=await client.query('INSERT INTO customers(full_name,phone,city,address) VALUES($1,$2,$3,$4) ON CONFLICT(phone) DO UPDATE SET full_name=EXCLUDED.full_name,city=EXCLUDED.city,address=EXCLUDED.address RETURNING id',[b.customer.full_name,b.customer.phone,b.customer.city,b.customer.address]);
 const number='FLB-'+new Date().toISOString().slice(2,10).replace(/-/g,'')+'-'+crypto.randomBytes(4).toString('hex').toUpperCase();
 const o=await client.query(`INSERT INTO orders(order_number,customer_id,source,status,subtotal,delivery_fee,total,payment_method,delivery_notes) VALUES($1,$2,$3,'PAYMENT_PENDING',$4,$5,$6,$7,$8) RETURNING *`,[number,cr.rows[0].id,source,subtotal,b.delivery_fee,total,b.payment_method||null,b.delivery_notes||null]);
 let paymentIntent=null;
 const selectedProvider=normalizeProvider(b.payment_method);
 if(b.payment_method && PROVIDERS.includes(selectedProvider)) {
  const merchantReference=`SM-${Date.now()}-${require('crypto').randomBytes(6).toString('hex').toUpperCase()}`;
  const payment=await client.query(`INSERT INTO payments(order_id,provider,method,merchant_reference,amount,currency,status) VALUES($1,$2,$3,$4,$5,'XOF','PENDING') RETURNING id,status,merchant_reference`,[o.rows[0].id,selectedProvider,b.payment_method,merchantReference,total]);
  paymentIntent=payment.rows[0];
 }
 for(const i of b.items) await client.query('INSERT INTO order_items(order_id,product_ref,product_name,quantity,unit_price,line_total) VALUES($1,$2,$3,$4,$5,$6)',[o.rows[0].id,i.product_ref||null,i.product_name,i.quantity,i.unit_price,i.quantity*i.unit_price]);
 await client.query('INSERT INTO activity_logs(actor_label,action,entity_type,entity_id,details,ip_address) VALUES($1,$2,$3,$4,$5,$6)',[source==='SHOP'?'FLO LA BOSS SHOP':(req.user?.full_name||'Employé'),'ORDER_CREATED','ORDER',o.rows[0].id,JSON.stringify({order_number:number,total,currency:'XOF',actor_id:req.user?.id||null}),req.ip]);
 const response={order:{id:o.rows[0].id,order_number:number,status:o.rows[0].status,subtotal,delivery_fee:b.delivery_fee,total,currency:'XOF'},payment:paymentIntent};
 if(source==='SHOP') await client.query('INSERT INTO shop_order_idempotency(idempotency_key,request_hash,response) VALUES($1,$2,$3)',[idempotencyKey,requestHash,JSON.stringify(response)]);
 await client.query('COMMIT');res.status(201).json(response);
 }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
}
app.post('/api/shop/orders',async(req,res)=>{
 const key=req.get('Idempotency-Key')||'';
 if(!/^[A-Za-z0-9._:-]{16,128}$/.test(key))return res.status(400).json({error:'En-tête Idempotency-Key obligatoire (16 à 128 caractères)'});
 if(!constantTimeSecretEqual(process.env.SHOP_API_KEY,req.get('X-Shop-Api-Key')||''))return res.status(401).json({error:'Clé boutique invalide'});
 try{await createOrder(req,res,'SHOP')}catch(e){if(e.code)console.error('Commande boutique:',e.code,e.message);res.status(400).json({error:e.errors?.[0]?.message||(e.code?'Commande invalide':e.message)||'Commande invalide'});}
});
app.post('/api/orders',requireAuth,allow('DIRECTOR','CASHIER','ORDERS'),async(req,res)=>{try{await createOrder(req,res,'MANUAL')}catch(e){res.status(400).json({error:e.errors?.[0]?.message||'Commande invalide'});}});
app.get('/api/orders',requireAuth,allow('DIRECTOR','CASHIER','ORDERS'),async(req,res)=>{const status=req.query.status;const args=[];let where='';if(status){args.push(status);where='WHERE o.status=$1';}const r=await query(`SELECT o.*,c.full_name customer_name,c.phone,c.city,c.address FROM orders o LEFT JOIN customers c ON c.id=o.customer_id ${where} ORDER BY o.created_at DESC LIMIT 200`,args);res.json({orders:r.rows});});
app.get('/api/payments',requireAuth,allow('DIRECTOR','CASHIER'),async(req,res)=>{const r=await query(`SELECT p.id,p.provider,p.method,p.provider_reference,p.amount,p.currency,p.status,p.verified_at,p.accepted_at,p.created_at,o.id order_id,o.order_number,o.total order_total,o.status order_status,c.full_name customer_name,c.phone FROM payments p JOIN orders o ON o.id=p.order_id LEFT JOIN customers c ON c.id=o.customer_id ORDER BY p.created_at DESC LIMIT 300`);res.json({payments:r.rows});});
app.get('/api/orders/:id',requireAuth,allow('DIRECTOR','CASHIER','ORDERS'),async(req,res)=>{const o=await query('SELECT o.*,c.full_name customer_name,c.phone,c.city,c.address FROM orders o LEFT JOIN customers c ON c.id=o.customer_id WHERE o.id=$1',[req.params.id]);if(!o.rowCount)return res.status(404).json({error:'Commande introuvable'});const [items,payments]=await Promise.all([query('SELECT * FROM order_items WHERE order_id=$1',[req.params.id]),query('SELECT id,provider,method,provider_reference,amount,currency,status,verified_at,accepted_at FROM payments WHERE order_id=$1',[req.params.id])]);res.json({order:o.rows[0],items:items.rows,payments:payments.rows});});
app.post('/api/orders/:id/payments',requireAuth,allow('DIRECTOR','CASHIER'),async(req,res)=>{try{const b=z.object({provider:z.string().min(2),method:z.string().min(2),amount:z.number().int().nonnegative(),currency:z.string().length(3).default('XOF'),provider_reference:z.string().optional(),status:z.enum(['PENDING','VERIFYING','FAILED','MANUAL_REVIEW']).default('PENDING')}).parse(req.body);const merchantReference=`SM-${Date.now()}-${require('crypto').randomBytes(6).toString('hex').toUpperCase()}`;const provider=normalizeProvider(b.provider);const r=await query('INSERT INTO payments(order_id,provider,method,merchant_reference,amount,currency,provider_reference,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,status,merchant_reference',[req.params.id,provider,b.method,merchantReference,b.amount,b.currency,b.provider_reference||null,b.status]);await audit(req,'PAYMENT_RECORDED','PAYMENT',r.rows[0].id,{order_id:req.params.id,status:b.status,provider});res.status(201).json({payment:r.rows[0]});}catch(e){res.status(400).json({error:e.errors?.[0]?.message||'Paiement invalide'});}});
app.post('/api/payments/:id/accept',requireAuth,allow('DIRECTOR','CASHIER'),async(req,res)=>{const c=await pool.connect();try{await c.query('BEGIN');const p=await c.query('SELECT * FROM payments WHERE id=$1 FOR UPDATE',[req.params.id]);if(!p.rowCount){await c.query('ROLLBACK');return res.status(404).json({error:'Paiement introuvable'});}const payment=p.rows[0];if(payment.status!=='PROVIDER_CONFIRMED'){await c.query('ROLLBACK');return res.status(409).json({error:'Le prestataire doit avoir confirmé le paiement avant acceptation caisse'});}const order=await c.query('SELECT id,total,currency,status FROM orders WHERE id=$1 FOR UPDATE',[payment.order_id]);if(!order.rowCount || Number(order.rows[0].total)!==Number(payment.amount) || order.rows[0].currency!==payment.currency){await c.query('ROLLBACK');return res.status(409).json({error:'Montant ou devise du paiement différent de la commande'});}if(['CANCELLED','DELIVERED'].includes(order.rows[0].status)){await c.query('ROLLBACK');return res.status(409).json({error:'Cette commande ne peut plus être encaissée'});}const u=await c.query("UPDATE payments SET status='CASH_ACCEPTED',accepted_by=$2,accepted_at=now() WHERE id=$1 RETURNING *",[payment.id,req.user.id]);await c.query("UPDATE orders SET status='PREPARING',updated_at=now() WHERE id=$1",[payment.order_id]);await c.query('INSERT INTO activity_logs(actor_id,actor_label,action,entity_type,entity_id,details,ip_address) VALUES($1,$2,$3,$4,$5,$6,$7)',[req.user.id,req.user.full_name,'PAYMENT_ACCEPTED','PAYMENT',payment.id,JSON.stringify({order_id:payment.order_id,amount:payment.amount}),req.ip]);await c.query('COMMIT');const sms=await queueOrderSms(payment.order_id,'PAYMENT_ACCEPTED');res.json({payment:{id:u.rows[0].id,status:u.rows[0].status},order_status:'PREPARING',sms_status:sms.status});}catch(e){await c.query('ROLLBACK');res.status(500).json({error:'Erreur lors de la validation'});}finally{c.release();}});
app.patch('/api/orders/:id/status',requireAuth,allow('DIRECTOR','ORDERS'),async(req,res)=>{const c=await pool.connect();try{const b=z.object({status:z.enum(['PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED'])}).parse(req.body);await c.query('BEGIN');const current=await c.query('SELECT id,status FROM orders WHERE id=$1 FOR UPDATE',[req.params.id]);if(!current.rowCount){await c.query('ROLLBACK');return res.status(404).json({error:'Commande introuvable'});}const from=current.rows[0].status;const allowed={PREPARING:['OUT_FOR_DELIVERY','CANCELLED'],OUT_FOR_DELIVERY:['DELIVERED','CANCELLED'],DELIVERED:[],CANCELLED:[]};if(!allowed[from]?.includes(b.status)){await c.query('ROLLBACK');return res.status(409).json({error:`Transition interdite : ${from} vers ${b.status}`});}if(b.status==='OUT_FOR_DELIVERY' && !['DIRECTOR','ORDERS','DELIVERY'].includes(req.user.role)){await c.query('ROLLBACK');return res.status(403).json({error:'Permission insuffisante'});}const r=await c.query('UPDATE orders SET status=$1,updated_at=now() WHERE id=$2 RETURNING id,status',[b.status,req.params.id]);await c.query('INSERT INTO activity_logs(actor_id,actor_label,action,entity_type,entity_id,details,ip_address) VALUES($1,$2,$3,$4,$5,$6,$7)',[req.user.id,req.user.full_name,'ORDER_STATUS_CHANGED','ORDER',req.params.id,JSON.stringify({from,to:b.status}),req.ip]);await c.query('COMMIT');const sms=['OUT_FOR_DELIVERY','DELIVERED'].includes(b.status)?await queueOrderSms(req.params.id,b.status):{status:'NOT_REQUIRED'};res.json({order:r.rows[0],sms_status:sms.status});}catch(e){await c.query('ROLLBACK');res.status(400).json({error:e.errors?.[0]?.message||'Statut invalide'});}finally{c.release();}});
app.get('/api/sms',requireAuth,allow('DIRECTOR','CASHIER','ORDERS'),async(_req,res)=>{const r=await query(`SELECT s.*,o.order_number,c.full_name customer_name FROM sms_logs s LEFT JOIN orders o ON o.id=s.order_id LEFT JOIN customers c ON c.id=o.customer_id ORDER BY s.created_at DESC LIMIT 300`);res.json({messages:r.rows,configured:Boolean(process.env.SMS_API_URL&&process.env.SMS_API_TOKEN)});});
app.post('/api/sms/:id/retry',requireAuth,allow('DIRECTOR','CASHIER','ORDERS'),async(req,res)=>{const r=await query("SELECT * FROM sms_logs WHERE id=$1 AND status IN ('FAILED','NOT_CONFIGURED')",[req.params.id]);if(!r.rowCount)return res.status(404).json({error:'SMS introuvable ou non renvoyable'});await query("UPDATE sms_logs SET status='QUEUED',error=NULL WHERE id=$1",[req.params.id]);const result=await sendSms({...r.rows[0],status:'QUEUED'});await audit(req,'SMS_RETRY','SMS',req.params.id,{status:result.status});res.json({sms:{id:req.params.id,status:result.status}});});
// SMART MANAGER v0.5 — livraison : attribution, prise en charge et preuve de remise.
app.get('/api/deliveries',requireAuth,allow('DIRECTOR','ORDERS','DELIVERY'),async(req,res)=>{
 const args=[]; let where='';
 if(req.user.role==='DELIVERY'){args.push(req.user.id);where='WHERE d.courier_id=$1';}
 const r=await query(`SELECT d.*,u.full_name courier_name,o.order_number,o.status order_status,o.total order_total,c.full_name customer_name,c.phone customer_phone,c.city,c.address
 FROM deliveries d JOIN orders o ON o.id=d.order_id LEFT JOIN customers c ON c.id=o.customer_id LEFT JOIN users u ON u.id=d.courier_id ${where} ORDER BY d.assigned_at DESC LIMIT 300`,args);
 res.json({deliveries:r.rows});
});
app.get('/api/delivery/eligible-orders',requireAuth,allow('DIRECTOR','ORDERS'),async(_req,res)=>{
 const r=await query(`SELECT o.id,o.order_number,o.total,c.full_name customer_name,c.phone,c.address,c.city FROM orders o LEFT JOIN customers c ON c.id=o.customer_id LEFT JOIN deliveries d ON d.order_id=o.id WHERE o.status IN ('PREPARING','OUT_FOR_DELIVERY') ORDER BY o.created_at ASC LIMIT 200`);res.json({orders:r.rows});
});
app.get('/api/delivery/couriers',requireAuth,allow('DIRECTOR','ORDERS'),async(_req,res)=>{
 const r=await query("SELECT id,full_name,NULL::varchar phone FROM users WHERE role='DELIVERY' AND active=true ORDER BY full_name");
 res.json({couriers:r.rows});
});
app.post('/api/orders/:id/delivery',requireAuth,allow('DIRECTOR','ORDERS'),async(req,res)=>{
 const b=z.object({courier_id:z.string().uuid(),cash_to_collect:z.number().int().nonnegative().default(0),delivery_fee:z.number().int().nonnegative().default(0),recipient_name:z.string().max(160).optional(),recipient_phone:z.string().max(40).optional(),delivery_address:z.string().max(1000).optional(),delivery_note:z.string().max(1000).optional()}).parse(req.body);
 const c=await pool.connect();try{await c.query('BEGIN');
 const o=await c.query("SELECT o.id,o.status,o.total,c.full_name,c.phone,c.address FROM orders o LEFT JOIN customers c ON c.id=o.customer_id WHERE o.id=$1 FOR UPDATE",[req.params.id]);
 if(!o.rowCount){await c.query('ROLLBACK');return res.status(404).json({error:'Commande introuvable'});}
 if(!['PREPARING','OUT_FOR_DELIVERY'].includes(o.rows[0].status)){await c.query('ROLLBACK');return res.status(409).json({error:'La commande doit être en préparation avant attribution au livreur'});}
 const courier=await c.query("SELECT id FROM users WHERE id=$1 AND role='DELIVERY' AND active=true",[b.courier_id]);
 if(!courier.rowCount){await c.query('ROLLBACK');return res.status(400).json({error:'Livreur actif introuvable'});}
 const d=await c.query(`INSERT INTO deliveries(order_id,courier_id,status,delivery_fee,cash_to_collect,recipient_name,recipient_phone,delivery_address,delivery_note,assigned_by)
 VALUES($1,$2,'ASSIGNED',$3,$4,$5,$6,$7,$8,$9)
 ON CONFLICT(order_id) DO UPDATE SET courier_id=EXCLUDED.courier_id,status='ASSIGNED',delivery_fee=EXCLUDED.delivery_fee,cash_to_collect=EXCLUDED.cash_to_collect,recipient_name=EXCLUDED.recipient_name,recipient_phone=EXCLUDED.recipient_phone,delivery_address=EXCLUDED.delivery_address,delivery_note=EXCLUDED.delivery_note,assigned_by=EXCLUDED.assigned_by,assigned_at=now(),updated_at=now(),picked_up_at=NULL,delivered_at=NULL
 RETURNING *`,[req.params.id,b.courier_id,b.delivery_fee,b.cash_to_collect,b.recipient_name||o.rows[0].full_name,b.recipient_phone||o.rows[0].phone,b.delivery_address||o.rows[0].address,b.delivery_note||null,req.user.id]);
 await c.query('INSERT INTO activity_logs(actor_id,actor_label,action,entity_type,entity_id,details,ip_address) VALUES($1,$2,$3,$4,$5,$6,$7)',[req.user.id,req.user.full_name,'DELIVERY_ASSIGNED','DELIVERY',d.rows[0].id,JSON.stringify({order_id:req.params.id,courier_id:b.courier_id}),req.ip]);
 await c.query('COMMIT');res.status(201).json({delivery:d.rows[0]});
 }catch(e){await c.query('ROLLBACK');res.status(400).json({error:e.errors?.[0]?.message||'Attribution impossible'});}finally{c.release();}
});
app.patch('/api/deliveries/:id/status',requireAuth,allow('DIRECTOR','DELIVERY'),async(req,res)=>{
 const b=z.object({status:z.enum(['PICKED_UP','DELIVERED','FAILED','RETURNED']),collected_amount:z.number().int().nonnegative().optional(),proof_note:z.string().max(1000).optional()}).parse(req.body);
 const c=await pool.connect();try{await c.query('BEGIN');
 const d=await c.query('SELECT * FROM deliveries WHERE id=$1 FOR UPDATE',[req.params.id]);
 if(!d.rowCount){await c.query('ROLLBACK');return res.status(404).json({error:'Livraison introuvable'});}
 const row=d.rows[0];if(req.user.role==='DELIVERY' && row.courier_id!==req.user.id){await c.query('ROLLBACK');return res.status(403).json({error:'Cette livraison ne vous est pas attribuée'});}
 const transitions={ASSIGNED:['PICKED_UP','FAILED'],PICKED_UP:['DELIVERED','FAILED','RETURNED'],FAILED:['ASSIGNED'],RETURNED:[],DELIVERED:[]};
 if(!transitions[row.status]?.includes(b.status)){await c.query('ROLLBACK');return res.status(409).json({error:`Transition de livraison interdite : ${row.status} vers ${b.status}`});}
 const collected=b.collected_amount??0;if(collected>Number(row.cash_to_collect)){await c.query('ROLLBACK');return res.status(400).json({error:'Le montant encaissé dépasse le montant prévu'});}
 if(b.status==='DELIVERED' && Number(row.cash_to_collect)>0 && collected!==Number(row.cash_to_collect)){await c.query('ROLLBACK');return res.status(409).json({error:'Le montant à encaisser doit être confirmé intégralement ou régularisé par la direction'});}
 const upd=await c.query(`UPDATE deliveries SET status=$1,collected_amount=$2,proof_note=COALESCE($3,proof_note),picked_up_at=CASE WHEN $1='PICKED_UP' THEN now() ELSE picked_up_at END,delivered_at=CASE WHEN $1='DELIVERED' THEN now() ELSE delivered_at END,updated_at=now() WHERE id=$4 RETURNING *`,[b.status,collected,b.proof_note||null,req.params.id]);
 if(b.status==='DELIVERED') await c.query("UPDATE orders SET status='DELIVERED',updated_at=now() WHERE id=$1",[row.order_id]);
 if(b.status==='PICKED_UP') await c.query("UPDATE orders SET status='OUT_FOR_DELIVERY',updated_at=now() WHERE id=$1 AND status='PREPARING'",[row.order_id]);
 await c.query('INSERT INTO activity_logs(actor_id,actor_label,action,entity_type,entity_id,details,ip_address) VALUES($1,$2,$3,$4,$5,$6,$7)',[req.user.id,req.user.full_name,'DELIVERY_STATUS_CHANGED','DELIVERY',req.params.id,JSON.stringify({from:row.status,to:b.status,collected_amount:collected,proof_note:b.proof_note||null}),req.ip]);
 await c.query('COMMIT');const sms=b.status==='DELIVERED'?await queueOrderSms(row.order_id,'DELIVERED'):{status:'NOT_REQUIRED'};res.json({delivery:upd.rows[0],sms_status:sms.status});
 }catch(e){await c.query('ROLLBACK');res.status(400).json({error:e.errors?.[0]?.message||'Mise à jour impossible'});}finally{c.release();}
});

// SMART MANAGER v0.6 — CRM clients : fiche, historique et indicateurs calculés depuis les commandes.
app.get('/api/customers',requireAuth,allow('DIRECTOR','CASHIER','ORDERS'),async(req,res)=>{
 const q=String(req.query.q||'').trim().slice(0,100);
 const args=[]; let where='';
 if(q){args.push(`%${q}%`);where=`WHERE c.full_name ILIKE $1 OR c.phone ILIKE $1 OR COALESCE(c.city,'') ILIKE $1`;}
 const r=await query(`SELECT c.id,c.full_name,c.phone,c.email,c.city,c.address,c.customer_note,c.created_at,c.updated_at,
 COUNT(o.id)::int order_count,COALESCE(SUM(o.total) FILTER(WHERE o.status IN ('PREPARING','OUT_FOR_DELIVERY','DELIVERED')),0)::bigint confirmed_total,
 MAX(o.created_at) last_order_at
 FROM customers c LEFT JOIN orders o ON o.customer_id=c.id ${where}
 GROUP BY c.id ORDER BY last_order_at DESC NULLS LAST,c.created_at DESC LIMIT 300`,args);
 res.json({customers:r.rows});
});
app.get('/api/customers/:id',requireAuth,allow('DIRECTOR','CASHIER','ORDERS'),async(req,res)=>{
 const r=await query(`SELECT c.id,c.full_name,c.phone,c.email,c.city,c.address,c.customer_note,c.created_at,c.updated_at,
 COUNT(o.id)::int order_count,COALESCE(SUM(o.total) FILTER(WHERE o.status IN ('PREPARING','OUT_FOR_DELIVERY','DELIVERED')),0)::bigint confirmed_total
 FROM customers c LEFT JOIN orders o ON o.customer_id=c.id WHERE c.id=$1 GROUP BY c.id`,[req.params.id]);
 if(!r.rowCount)return res.status(404).json({error:'Client introuvable'});
 const orders=await query(`SELECT id,order_number,status,total,currency,payment_method,created_at FROM orders WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 100`,[req.params.id]);
 res.json({customer:r.rows[0],orders:orders.rows});
});
app.patch('/api/customers/:id',requireAuth,allow('DIRECTOR','CASHIER','ORDERS'),async(req,res)=>{
 try{
  const b=z.object({full_name:z.string().min(2).max(160),phone:z.string().min(6).max(40),email:z.string().email().optional().or(z.literal('')),city:z.string().max(100).optional(),address:z.string().max(1000).optional(),customer_note:z.string().max(2000).optional()}).parse(req.body);
  const r=await query(`UPDATE customers SET full_name=$1,phone=$2,email=NULLIF($3,''),city=$4,address=$5,customer_note=$6,updated_at=now() WHERE id=$7 RETURNING id,full_name,phone,email,city,address,customer_note,updated_at`,
  [b.full_name,b.phone,b.email||'',b.city||null,b.address||null,b.customer_note||null,req.params.id]);
  if(!r.rowCount)return res.status(404).json({error:'Client introuvable'});
  await audit(req,'CUSTOMER_UPDATED','CUSTOMER',req.params.id,{});
  res.json({customer:r.rows[0]});
 }catch(e){res.status(400).json({error:e.code==='23505'?'Ce numéro de téléphone est déjà associé à un autre client':e.errors?.[0]?.message||'Informations client invalides'});}
});

app.get('/api/activity',requireAuth,allow('DIRECTOR'),async(_req,res)=>{const r=await query('SELECT * FROM activity_logs ORDER BY created_at DESC LIMIT 300');res.json({activities:r.rows});});
app.get('/api/dashboard',requireAuth,allow('DIRECTOR','CASHIER','ORDERS'),async(_req,res)=>{const r=await query(`SELECT COUNT(*)::int total_orders,COUNT(*) FILTER(WHERE status IN ('PAYMENT_PENDING','PAYMENT_REVIEW'))::int pending_orders,COUNT(*) FILTER(WHERE status='PREPARING')::int preparing_orders,COUNT(*) FILTER(WHERE status='OUT_FOR_DELIVERY')::int deliveries,SUM(total) FILTER(WHERE status IN ('PREPARING','OUT_FOR_DELIVERY','DELIVERED'))::bigint paid_revenue FROM orders WHERE created_at >= date_trunc('month',now())`);res.json({month:r.rows[0]});});
app.use((err,_req,res,_next)=>{
 if(res.headersSent)return;
 if(err&&err.name==='ZodError')return res.status(400).json({error:err.errors?.[0]?.message||'Requête invalide'});
 if(err&&err.code==='22P02')return res.status(400).json({error:'Identifiant ou valeur invalide'});
 if(err&&err.type==='entity.parse.failed')return res.status(400).json({error:'Corps JSON invalide'});
 if(err&&err.type==='entity.too.large')return res.status(413).json({error:'Requête trop volumineuse'});
 console.error('Erreur non gérée:',err&&err.message?err.message:err);
 res.status(500).json({error:'Erreur serveur'});
});
module.exports = { app };

// Le point d'entrée Node.js reste disponible pour le développement local
// (uniquement en exécution directe : `node src/server.js`). Cloudflare démarre
// cette même application Express via cloudflare:node/httpServerHandler.
if (process.env.CF_WORKER !== '1' && require.main === module) {
 const port=Number(process.env.PORT)||4000;
 const server=app.listen(port,'0.0.0.0',()=>console.log(`SMART MANAGER API active sur 0.0.0.0:${port}`));
 process.on('SIGTERM',()=>server.close(()=>pool.end()));
}
