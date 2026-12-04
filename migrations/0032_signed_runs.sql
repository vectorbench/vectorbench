-- A drawing made by `vectorbench draw` on a GitHub runner comes with GitHub's
-- signature over the drawing and the record of its run (worker/attest.js,
-- worker/partner.js readSigned). `proof` is what the signature established,
-- as JSON: the workflow and commit that signed, the run's address, the model
-- and setting the run asked for, and the provider's response ids. NULL for
-- every drawing that came without one, which rests on review alone.
ALTER TABLE entries ADD COLUMN proof TEXT;
