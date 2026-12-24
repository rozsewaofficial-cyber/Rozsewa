/**
 * A customer may sign up without an email. The live database still had the
 * email index from before that was allowed, which lets only ONE account have
 * none. The server must bring such an index up to date when it starts. Needs a
 * scratch replica set (it changes indexes there):
 *
 *   TEST_DB_URI=mongodb://127.0.0.1:27119/sparseindex?replicaSet=rs0 node scripts/sparseIndexCheck.js
 */
const assert = require('assert');
const mongoose = require('mongoose');
const uri = process.env.TEST_DB_URI;
if (!uri || !/127\.0\.0\.1|localhost/.test(uri)) { console.error('Set TEST_DB_URI to a local scratch database.'); process.exit(1); }
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test';

const User = require('../models/User');
const { remember } = require('../utils/mobileProof');
const { registerUser } = require('../controllers/authController');
const { repairSparseIndexes } = require('../utils/repairIndexes');

let passed = 0;
const check = async (l, f) => { await f(); passed += 1; console.log(`  ok  ${l}`); };
let n = Number(String(Date.now()).slice(-8));
const signUp = async (email) => {
    const mobile = `96${String(n += 1).padStart(8, '0')}`;
    await remember(mobile);
    const out = { code: 200 };
    await registerUser({ body: { name: 'ZZ Sparse', mobile, email, password: 'secret1', address: '42 MG Road' } },
        { status(c) { out.code = c; return this; }, json(b) { out.body = b; return this; } });
    return out;
};
const emailIndex = async () => (await User.collection.indexes()).find((i) => i.key.email === 1);

(async () => {
    // Its own database, so no other check's indexes are touched.
    const db = new URL(uri); db.pathname = '/sparseindex';
    await mongoose.connect(db.toString(), { autoIndex: false });
    const log = console.log;
    try {
        await User.collection.deleteMany({ name: 'ZZ Sparse' });
        await User.createCollection().catch(() => {});
        if (await emailIndex()) await User.collection.dropIndex('email_1');
        await User.collection.createIndex({ email: 1 }, { unique: true }); // as on the live database

        await check('with the old index a second sign up without an email fails, in plain words', async () => {
            assert.strictEqual((await signUp()).code, 201);
            const second = await signUp();
            assert.strictEqual(second.code, 400);
            assert.ok(!/E11000|dup key/.test(second.body.message), second.body.message);
        });
        await check('starting the server fixes it: any number can sign up without one', async () => {
            await repairSparseIndexes();
            assert.strictEqual((await emailIndex()).sparse, true);
            assert.strictEqual((await signUp()).code, 201);
            assert.strictEqual((await signUp('')).code, 201);
        });
        await check('the same email twice is still refused, by the database too', async () => {
            const email = `zz${n}@example.com`;
            assert.strictEqual((await signUp(email)).code, 201);
            assert.strictEqual((await signUp(email)).code, 400);
            await assert.rejects(User.collection.insertOne({ name: 'ZZ Sparse', email }), { code: 11000 });
        });
        await check('an index that is already right is left alone', async () => {
            const real = User.collection.dropIndex; let dropped = 0;
            User.collection.dropIndex = (...a) => { dropped += 1; return real.apply(User.collection, a); };
            try { await repairSparseIndexes(); } finally { User.collection.dropIndex = real; }
            assert.strictEqual(dropped, 0);
        });
        await check('no account was changed or lost', async () => {
            assert.strictEqual(await User.countDocuments({ name: 'ZZ Sparse' }), 4);
        });
        log(`\n${passed} sparse index checks passed.`);
    } catch (e) {
        console.error(e); process.exitCode = 1;
    } finally {
        const ids = await User.find({ name: 'ZZ Sparse' }).distinct('_id');
        await mongoose.connection.collection('wallets').deleteMany({ userId: { $in: ids } });
        await User.collection.deleteMany({ name: 'ZZ Sparse' });
        await mongoose.disconnect();
    }
})();
