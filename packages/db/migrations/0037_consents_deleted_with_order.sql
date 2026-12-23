-- Consents of an abandoned cart order are deleted with it (odd/tasks/hotfix-2026-11-28.md T1, S1, ADR 0010
-- amendment 2026-11-28). contact_consents stays append-only (0001) with one exception: inside the deletion
-- of one order, which sets the transaction-local marker `app.deleting_order` to that order's id, the
-- consents of that order may be deleted while the order still exists, is expired and has no payment row.
-- The marker alone is not enough: the order's state is checked here too. Updates are always refused, and a
-- consent with no order (a withdrawal recorded by support) is never deleted. The other append-only tables
-- keep app.forbid_mutation().
CREATE OR REPLACE FUNCTION app.guard_contact_consents() RETURNS trigger
	LANGUAGE plpgsql
	AS $$
DECLARE
	deleting text := nullif(current_setting('app.deleting_order', true), '');
BEGIN
	IF TG_OP = 'DELETE'
		AND deleting IS NOT NULL
		AND OLD.order_id IS NOT NULL
		AND OLD.order_id::text = deleting
		AND EXISTS (SELECT 1 FROM app.orders o WHERE o.id = OLD.order_id AND o.status = 'expired')
		AND NOT EXISTS (SELECT 1 FROM app.payments p WHERE p.order_id = OLD.order_id)
	THEN
		RETURN OLD;
	END IF;
	RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;
--> statement-breakpoint
DROP TRIGGER contact_consents_append_only ON app.contact_consents;
--> statement-breakpoint
CREATE TRIGGER contact_consents_append_only BEFORE UPDATE OR DELETE ON app.contact_consents
	FOR EACH ROW EXECUTE FUNCTION app.guard_contact_consents();
