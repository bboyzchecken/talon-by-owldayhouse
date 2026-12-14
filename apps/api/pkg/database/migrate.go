package database

import (
	"errors"
	"strings"

	"github.com/go-gormigrate/gormigrate/v2"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/owldayhouse/odh-internal-api/pkg/egpradar"
	"github.com/owldayhouse/odh-internal-api/pkg/models"
)

// allModels is the AutoMigrate list. A new internal tool adds its models here.
func allModels() []interface{} {
	return []interface{}{
		&models.User{},
		&models.Setting{},
		&models.File{},
		&models.Lead{},
		&models.Contact{},
		&models.Activity{},
		&models.Deal{},
		&models.Target{},
		&models.OwnershipLog{},
		&models.EgpAnnouncement{},
		&models.EgpSettingsRow{},
		&models.InboundRequest{},
		&models.BillingContact{},
		&models.Product{},
		&models.PaymentMethod{},
		&models.Document{},
		&models.DocumentItem{},
		&models.DocumentNumbering{},
		&models.DocumentCounter{},
		&models.DocumentEvent{},
		&models.Payment{},
	}
}

// migrationLockKey is the PostgreSQL advisory lock taken while migrating.
const migrationLockKey = 7262011

// Migrate runs every migration in order. It is safe to call on every boot.
//
// It runs in one transaction that first takes an advisory lock, so two
// processes starting at once (two containers, or two test packages on one
// database) migrate one after the other instead of both adding the same
// column. PostgreSQL's DDL is transactional, so a failed migration leaves
// nothing half-applied.
func Migrate(db *gorm.DB) error {
	return db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec(`SELECT pg_advisory_xact_lock(?)`, migrationLockKey).Error; err != nil {
			return err
		}
		return migrations(tx).Migrate()
	})
}

func migrations(db *gorm.DB) *gormigrate.Gormigrate {
	return gormigrate.New(db, gormigrate.DefaultOptions, []*gormigrate.Migration{
		{
			// pg_trgm powers the "a lead with a similar name already exists"
			// warning, so the extension has to exist before the index.
			ID: "20261109_01_pg_trgm",
			Migrate: func(tx *gorm.DB) error {
				return tx.Exec(`CREATE EXTENSION IF NOT EXISTS pg_trgm`).Error
			},
			Rollback: func(tx *gorm.DB) error {
				return tx.Exec(`DROP EXTENSION IF EXISTS pg_trgm`).Error
			},
		},
		{
			ID: "20261109_02_initial",
			Migrate: func(tx *gorm.DB) error {
				return tx.AutoMigrate(allModels()...)
			},
			Rollback: func(tx *gorm.DB) error {
				return tx.Migrator().DropTable(
					"ownership_logs", "targets", "deals", "activities",
					"contacts", "leads", "files", "settings", "users",
				)
			},
		},
		{
			// A trigram index so similarity() over normalized_name stays fast
			// as the trade-fair exhibitor lists pile up.
			ID: "20261109_03_leads_name_trgm_index",
			Migrate: func(tx *gorm.DB) error {
				return tx.Exec(
					`CREATE INDEX IF NOT EXISTS idx_leads_normalized_name_trgm
					 ON leads USING gin (normalized_name gin_trgm_ops)`,
				).Error
			},
			Rollback: func(tx *gorm.DB) error {
				return tx.Exec(`DROP INDEX IF EXISTS idx_leads_normalized_name_trgm`).Error
			},
		},
		{
			// The cut-off after which only an admin may register a sales
			// person's own existing customer.
			ID: "20261109_04_default_settings",
			Migrate: func(tx *gorm.DB) error {
				var count int64
				if err := tx.Model(&models.Setting{}).
					Where("key = ?", models.SettingSalesExistingCutoff).
					Count(&count).Error; err != nil {
					return err
				}
				if count > 0 {
					return nil
				}
				return tx.Create(&models.Setting{
					Key:   models.SettingSalesExistingCutoff,
					Value: "2026-12-31",
				}).Error
			},
			Rollback: func(tx *gorm.DB) error {
				return tx.Where("key = ?", models.SettingSalesExistingCutoff).
					Delete(&models.Setting{}).Error
			},
		},
		{
			// e-GP Radar: public-procurement announcements imported from
			// e-GP's own CSV export, and the Radar's settings.
			ID: "20261110_01_egp_radar",
			Migrate: func(tx *gorm.DB) error {
				return tx.AutoMigrate(&models.EgpAnnouncement{}, &models.EgpSettingsRow{})
			},
			Rollback: func(tx *gorm.DB) error {
				return tx.Migrator().DropTable("egp_announcements", "egp_settings_rows")
			},
		},
		{
			// From the first real e-GP export: its ราคากลาง and
			// วันที่ประกาศผู้ชนะ columns.
			ID: "20261110_02_egp_reference_price_and_winner",
			Migrate: func(tx *gorm.DB) error {
				return tx.AutoMigrate(&models.EgpAnnouncement{})
			},
			Rollback: func(tx *gorm.DB) error {
				m := tx.Migrator()
				if err := m.DropColumn(&models.EgpAnnouncement{}, "reference_price"); err != nil {
					return err
				}
				return m.DropColumn(&models.EgpAnnouncement{}, "winner_announced_at")
			},
		},
		{
			ID: "20261111_01_egp_shortlist",
			Migrate: func(tx *gorm.DB) error {
				return tx.AutoMigrate(&models.EgpAnnouncement{})
			},
			Rollback: func(tx *gorm.DB) error {
				return tx.Migrator().DropColumn(&models.EgpAnnouncement{}, "shortlisted_at")
			},
		},
		{
			// Leads sent from e-GP before this showed only the agency and a
			// project number. Add the project title to the text the system
			// wrote; anything a person has edited since is left alone.
			ID:       "20261111_02_egp_lead_titles",
			Migrate:  backfillEgpLeadTitles,
			Rollback: func(tx *gorm.DB) error { return nil },
		},
		{
			// The public quote form writes here. It is its own table, not
			// `leads`, because the role the intake service connects with may
			// only INSERT into this one — nothing arriving from the open
			// internet can read or touch a customer record.
			ID: "20261116_01_inbound_requests",
			Migrate: func(tx *gorm.DB) error {
				return tx.AutoMigrate(&models.InboundRequest{})
			},
			Rollback: func(tx *gorm.DB) error {
				return tx.Migrator().DropTable("inbound_requests")
			},
		},
		{
			// The sales document system, step 1: the registers, documents and
			// their lines, and the numbering. Shaped to PEAK's model so the
			// accounting firm's PEAK can be fed later without a rebuild.
			ID:       "20261116_02_document_system",
			Migrate:  migrateDocumentSystem,
			Rollback: rollbackDocumentSystem,
		},
		{
			// An issued document keeps the buyer as they were at issue, so
			// editing a contact never changes a tax invoice already given out.
			ID: "20261116_03_document_buyer_snapshot",
			Migrate: func(tx *gorm.DB) error {
				if err := tx.AutoMigrate(&models.Document{}); err != nil {
					return err
				}
				// Documents issued before this column existed take the
				// contact as it is now — the closest thing to what was issued.
				return tx.Exec(`UPDATE documents d SET
					buyer_name = c.name, buyer_contact_type = c.contact_type,
					buyer_tax_number = c.tax_number, buyer_branch_code = c.branch_code,
					buyer_address = TRIM(CONCAT_WS(' ', NULLIF(c.address,''), NULLIF(c.sub_district,''),
						NULLIF(c.district,''), NULLIF(c.province,''), NULLIF(c.post_code,'')))
					FROM billing_contacts c
					WHERE c.id = d.contact_id AND d.status <> 'draft' AND COALESCE(d.buyer_name, '') = ''`).Error
			},
			Rollback: func(tx *gorm.DB) error {
				m := tx.Migrator()
				for _, col := range []string{"buyer_name", "buyer_contact_type", "buyer_tax_number", "buyer_branch_code", "buyer_address"} {
					if err := m.DropColumn(&models.Document{}, col); err != nil {
						return err
					}
				}
				return nil
			},
		},
		{
			// Money received against documents, with the receipt issued for
			// it and the withholding certificate owed (step 5).
			ID: "20261116_04_payments",
			Migrate: func(tx *gorm.DB) error {
				return tx.AutoMigrate(&models.Payment{})
			},
			Rollback: func(tx *gorm.DB) error {
				return tx.Migrator().DropTable("payments")
			},
		},
		{
			// Paying vendors (step 6): the withholding form is kept on the
			// payment, for the monthly PND3/PND53.
			ID: "20261116_05_payment_wht_form",
			Migrate: func(tx *gorm.DB) error {
				return tx.AutoMigrate(&models.Payment{})
			},
			Rollback: func(tx *gorm.DB) error {
				return tx.Migrator().DropColumn(&models.Payment{}, "wht_form")
			},
		},
		{
			// Monthly tax (step 7): one row per form and month, holding the
			// figures as they were filed; its log goes in document_events.
			ID: "20261116_06_tax_filings",
			Migrate: func(tx *gorm.DB) error {
				return tx.AutoMigrate(&models.TaxFiling{}, &models.DocumentEvent{})
			},
			Rollback: func(tx *gorm.DB) error {
				if err := tx.Migrator().DropColumn(&models.DocumentEvent{}, "tax_filing_id"); err != nil {
					return err
				}
				return tx.Migrator().DropTable("tax_filings")
			},
		},
		{
			// Working with the accounting firm: when a 50 ทวิ was asked of
			// them, and each month's hand-off (sent, the QR amount).
			ID: "20261117_01_accounting_handoff",
			Migrate: func(tx *gorm.DB) error {
				return tx.AutoMigrate(&models.Payment{}, &models.TaxFiling{})
			},
			Rollback: func(tx *gorm.DB) error {
				for _, col := range []string{"sent_at", "due_amount", "due_set_at"} {
					if err := tx.Migrator().DropColumn(&models.TaxFiling{}, col); err != nil {
						return err
					}
				}
				return tx.Migrator().DropColumn(&models.Payment{}, "wht_requested_at")
			},
		},
		{
			// The code printed against each line of a document.
			ID: "20261214_01_document_item_code",
			Migrate: func(tx *gorm.DB) error {
				return tx.AutoMigrate(&models.DocumentItem{})
			},
			Rollback: func(tx *gorm.DB) error {
				return tx.Migrator().DropColumn(&models.DocumentItem{}, "item_code")
			},
		},
		{
			// The receiving account printed on a quotation or invoice.
			ID: "20261215_01_document_pay_account",
			Migrate: func(tx *gorm.DB) error {
				return tx.AutoMigrate(&models.PaymentMethod{}, &models.Document{})
			},
			Rollback: func(tx *gorm.DB) error {
				m := tx.Migrator()
				if err := m.DropColumn(&models.PaymentMethod{}, "account_name"); err != nil {
					return err
				}
				for _, col := range []string{"pay_method_id", "pay_bank_name", "pay_account_name", "pay_account_no"} {
					if err := m.DropColumn(&models.Document{}, col); err != nil {
						return err
					}
				}
				return nil
			},
		},
	})
}

// defaultNumbering is how each type is numbered until an admin changes it:
// PEAK's format, PREFIX-YYYYMM then five digits, reset every month. QO, IV and
// RT are what owl-docs has been printing; the rest are proposals for the
// company to confirm.
func defaultNumbering() []models.DocumentNumbering {
	return []models.DocumentNumbering{
		{DocType: models.DocQuotation, Prefix: "QO"},
		{DocType: models.DocInvoice, Prefix: "IV"},
		{DocType: models.DocReceipt, Prefix: "RT"},
		{DocType: models.DocTaxInvoice, Prefix: "TX"},
		{DocType: models.DocCreditNote, Prefix: "CN"},
		{DocType: models.DocBillingNote, Prefix: "BN"},
		{DocType: models.DocDebitNote, Prefix: "DN"},
		{DocType: models.DocExpense, Prefix: "EXP"},
	}
}

func migrateDocumentSystem(tx *gorm.DB) error {
	if err := tx.AutoMigrate(
		&models.BillingContact{}, &models.Product{}, &models.PaymentMethod{},
		&models.Document{}, &models.DocumentItem{},
		&models.DocumentNumbering{}, &models.DocumentCounter{}, &models.DocumentEvent{},
	); err != nil {
		return err
	}

	// A number is unique within its type once issued; drafts all have an
	// empty code, so the index covers issued and voided documents only.
	if err := tx.Exec(
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_documents_type_code
		 ON documents (doc_type, code) WHERE code <> ''`,
	).Error; err != nil {
		return err
	}
	// A draft has no number and an issued document always has one.
	if err := tx.Exec(
		`DO $$ BEGIN
		   ALTER TABLE documents ADD CONSTRAINT chk_documents_code_status
		     CHECK ((status = 'draft') = (code = ''));
		 EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
	).Error; err != nil {
		return err
	}

	for _, rule := range defaultNumbering() {
		rule.Reset = models.ResetMonthly
		rule.Digits = 5
		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&rule).Error; err != nil {
			return err
		}
	}
	return nil
}

func rollbackDocumentSystem(tx *gorm.DB) error {
	return tx.Migrator().DropTable(
		"document_events", "document_counters", "document_numberings",
		"document_items", "documents", "payment_methods", "products", "billing_contacts",
	)
}

func backfillEgpLeadTitles(tx *gorm.DB) error {
	var rows []models.EgpAnnouncement
	if err := tx.Where("decision = ? AND lead_id IS NOT NULL", models.EgpDecisionSent).Find(&rows).Error; err != nil {
		return err
	}
	for _, row := range rows {
		var lead models.Lead
		if err := tx.First(&lead, *row.LeadID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				continue
			}
			return err
		}
		updates := map[string]interface{}{}
		if strings.HasPrefix(lead.SourceDetail, "e-GP "+row.ProjectID) {
			updates["source_detail"] = cutRunes(egpradar.ShortTitle(row.Title, 90)+" · "+lead.SourceDetail, 512)
		}
		if lead.NextAction == "อ่าน TOR / เตรียมยื่น e-GP "+row.ProjectID {
			updates["next_action"] = cutRunes("อ่าน TOR / เตรียมยื่น: "+egpradar.ShortTitle(row.Title, 60)+" (e-GP "+row.ProjectID+")", 500)
		}
		if len(updates) == 0 {
			continue
		}
		if err := tx.Model(&models.Lead{}).Where("id = ?", lead.ID).Updates(updates).Error; err != nil {
			return err
		}
	}
	return nil
}

func cutRunes(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n])
	}
	return s
}
