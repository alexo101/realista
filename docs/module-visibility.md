# Dashboard module access

The server checks the current account and effective visibility on every protected request. An agency's disabled setting cannot be enabled by an individual agent. Failure to check permissions denies access. The dashboard refreshes its settings every five seconds and discards cached private data when they change.

| Visibility setting | Private operations |
| --- | --- |
| Clients | Client lists, details and profile updates; property recommendations, links, client statuses and sending listings |
| Client sharing | Access to clients owned by another member of the same agency; both agency and agent settings must allow it |
| Calendar | Agent events, appointments, visit-request lists and status changes |
| Messages | Private inquiries, conversation lists, messages, read state and pins |
| Property manager | Management status, contracts, payments, incidents, communications, history, documents, document uploads and downloads |
| Reviews | Management list, responses, pins and requests for reviews |
| Workday control | Work sessions, team overview and work history |
| Absence control | Absence requests, team calendar and approval assignments |
| Services | The dashboard currently contains only a static coming-soon page; there are no private service APIs |

An agent can work with their own clients. When sharing is enabled, they can also work with clients owned by colleagues in their current agency; this rule applies to agency administrators as well. Calendar events and conversations belong to their assigned agent. Property-management data belongs to the property's agent or current agency. Child records must belong to the property in the request. Workday history and absence administration are restricted to the administrator's agency.

Super Admins have an explicit support exception to module and ownership restrictions. Client accounts can access their own profile, appointments, visit requests and conversations; professional visibility settings do not disable these client-facing flows.

Public property and agent discovery, public reviews, initial property inquiries, fraud reporting, and review confirmations do not require a professional module to be enabled. Public review responses omit confirmation tokens and reviewer email addresses. Public listing creation remains separate from professional property management.
