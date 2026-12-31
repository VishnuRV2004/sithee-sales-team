import { renderWorkspace, tabs, workspaceToolbar } from '../operations-ui.js';
import { render as renderCustomers } from './customers.js';
import { render as renderSuppliers } from './suppliers.js';

export async function render(root, ctx) {
  const canViewSuppliers = ['l1', 'l3', 'admin'].includes(ctx.state.user.role);
  const sections = [{ key: 'customers', label: 'Customers', href: '#/contacts' }];
  if (canViewSuppliers) sections.push({ key: 'suppliers', label: 'Suppliers', href: '#/contacts?tab=suppliers' });
  const suppliers = ctx.query.tab === 'suppliers';
  if (suppliers && !canViewSuppliers) {
    location.replace('#/contacts');
    return;
  }
  const navigation = tabs(sections, suppliers ? 'suppliers' : 'customers');
  renderWorkspace(root, `<div class="simple-page ops-workspace" data-workspace="contacts">
    ${workspaceToolbar(navigation, "")}<div data-contact-panel></div>
  </div>`);
  const renderDirectory = suppliers ? renderSuppliers : renderCustomers;
  await renderDirectory(root.querySelector('[data-contact-panel]'), ctx);
}
