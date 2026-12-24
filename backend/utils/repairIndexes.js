/**
 * Mongoose creates missing indexes but never changes one that exists. The
 * email index was made before an email was optional, so on an old database it
 * still counts "no email" as a value, and only one account may have it.
 *
 * Finds unique indexes the model calls sparse and the database does not, and
 * makes them again. Only the index changes; no account is touched. Runs at
 * every start and does nothing once they are right.
 */
const repairSparseIndexes = async (models = [require('../models/User'), require('../models/Provider')]) => {
    for (const model of models) {
        // Mongoose's own index creation first, so the two do not cross. It
        // fails on exactly the index this is here for.
        await model.init().catch(() => {});
        const existing = await model.collection.indexes().catch(() => []);
        for (const [key, options] of model.schema.indexes()) {
            if (!options.unique || !options.sparse) continue;
            const old = existing.find((i) => JSON.stringify(i.key) === JSON.stringify(key));
            if (!old || !old.unique || old.sparse || old.partialFilterExpression) continue;
            await model.collection.dropIndex(old.name);
            try {
                await model.collection.createIndex(key, { unique: true, sparse: true, name: old.name });
                console.log(`[Indexes] ${model.modelName} ${old.name}: accounts without a value are allowed now.`);
            } catch (error) {
                // Never left without a rule against duplicates.
                await model.collection.createIndex(key, { unique: true, name: old.name });
                throw error;
            }
        }
    }
};

module.exports = { repairSparseIndexes };
