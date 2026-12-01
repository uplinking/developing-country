// The API terms of use, shown in the developer console and kept word for word
// in docs/API_TERMS.md (a test compares them). Changing the text means raising
// TERMS_VERSION in src/worker/developer/limits.ts, which asks every
// organisation to accept again.

export interface TermsSection {
  title: string
  paragraphs: string[]
}

export const API_TERMS: TermsSection[] = [
  {
    title: 'What these terms cover',
    paragraphs: [
      'These terms apply to the developing-country.org data API and developer console. The service is run by Uplinking as a free public resource. By creating API keys your organisation agrees to them.',
    ],
  },
  {
    title: 'Your account and keys',
    paragraphs: [
      'Give us an accurate organisation name, website and contact email, and keep them current. We use them to know who is building on the data and to reach you about your use of it.',
      'Keep your keys secret. Anything done with a key is your organisation’s responsibility. If a key may have leaked, rotate or revoke it in the console.',
    ],
  },
  {
    title: 'Fair use',
    paragraphs: [
      'The API has a limit per key per minute and a monthly quota per organisation. Stay within them, and do not get round them by registering more than once or sharing keys between organisations. If you need more, ask.',
      'Do not use the service to break the law, to harm people, or to interfere with the service or with other users.',
    ],
  },
  {
    title: 'The data and its licences',
    paragraphs: [
      'We bring together data published by governments and other bodies. Each dataset carries a licence record taken from its publisher. Many publishers reserve their rights. Being able to read a dataset through the API does not by itself give you permission to republish it.',
      'You are responsible for using each dataset within its publisher’s terms, and for crediting the publisher as the dataset’s licence record asks. We grant you no rights in the data beyond those we hold ourselves.',
      'Where a dataset is published by developing-country.org, it is released under the open licence named on that dataset.',
    ],
  },
  {
    title: 'Datasets may be withdrawn or restricted',
    paragraphs: [
      'If a publisher asks us to stop distributing a dataset, or its terms do not allow a particular use, we may withdraw it or restrict it for some organisations. We will say why in the API’s response.',
    ],
  },
  {
    title: 'No warranty',
    paragraphs: [
      'The data is provided as it is. It can contain errors, gaps and delays, and it is not the official record. For anything that matters, check the figure against the publisher’s own source, which every dataset links to. The service may be unavailable at times.',
      'To the extent the law allows, we are not liable for losses arising from use of the service or the data.',
    ],
  },
  {
    title: 'Changes',
    paragraphs: [
      'Changes to the API are listed in its changelog. We will mark a route as deprecated at least six months before removing it. If these terms change in a way that matters, we will ask your organisation to accept the new version before it creates more keys.',
    ],
  },
  {
    title: 'Suspension',
    paragraphs: [
      'We may suspend a key or an organisation that breaks these terms or puts the service at risk. Where we can, we will tell you first and say why.',
    ],
  },
  {
    title: 'What we record',
    paragraphs: [
      'We keep your organisation’s details and members’ email addresses, a count of calls per key, endpoint and dataset, and a log of failed requests (the address called, the result and the time) for seven days so you can debug. We do not store the internet address a call came from.',
    ],
  },
  {
    title: 'Contact',
    paragraphs: ['Questions about these terms or about a dataset: team@developing-country.org.'],
  },
]
