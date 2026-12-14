-- Bell notifications for quotation item prices (owner request, 14 December 2026).
-- Management is notified when Coordination sends an item price for approval; the notification resolves once
-- Management decides. The coordinator who sent it is notified of the decision (with the reason if rejected).
-- Reference text carries the item and people only, never the price (notification_events is costing-free).
INSERT INTO notification_types(kind,title,email_enabled) VALUES
 ('Item price approval required','Item price approval required',true),
 ('Item price approved','Item price approved',false),
 ('Item price rejected','Item price rejected',false)
ON CONFLICT(kind) DO NOTHING;

ALTER VIEW notification_events RENAME TO before_item_price_events;
CREATE VIEW notification_events AS SELECT * FROM before_item_price_events
UNION ALL
SELECT 'item-price-request:'||p.id,'item-price:'||p.key,'Item price approval required',
 left(concat_ws(' | ',p.key,i.display_name,CASE WHEN i.pricing_basis='selling' THEN 'Selling price' ELSE 'Buying price' END||' sent for approval','Requested by '||u.display_name),1000),
 p.requested_by,p.requested_at,NULL::uuid,'management'::text,
 jsonb_build_object('target','dashboard','kind','Item price','request_id',p.id),true
FROM item_price_requests p JOIN item_master i ON i.key=p.key JOIN users u ON u.id=p.requested_by
-- Only undecided requests: once Management decides, the event leaves and the bell item resolves.
WHERE p.status='Awaiting approval'
UNION ALL
SELECT 'item-price-decision:'||p.id,'item-price-decision:'||p.id,
 CASE WHEN p.status='Approved' THEN 'Item price approved' ELSE 'Item price rejected' END,
 left(concat_ws(' | ',p.key,i.display_name,CASE WHEN p.status='Approved' THEN 'Approved: the item can be used in quotations' ELSE 'Rejected: '||p.reason END),1000),
 p.decided_by,p.decided_at,p.requested_by,'owner'::text,
 jsonb_build_object('target','masters','kind','Item price','request_id',p.id),false
FROM item_price_requests p JOIN item_master i ON i.key=p.key
WHERE p.status IN('Approved','Rejected');
