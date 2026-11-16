// Fictional sample content for "Fill with example".
export const EXAMPLE = {
  basics: {
    name: 'Alex Morgan',
    title: 'Senior Software Engineer',
    email: 'alex.morgan@example.com',
    phone: '+44 20 7946 0123',
    location: 'Manchester, UK',
    website: 'alexmorgan.example.com',
    linkedin: 'linkedin.com/in/alexmorgan-example',
    github: 'github.com/alexmorgan-example',
    summary:
      'Backend-focused engineer with 9 years of experience building payment and data platforms. I enjoy untangling slow, unreliable systems and mentoring engineers along the way.',
  },
  experience: [
    {
      role: 'Senior Software Engineer',
      company: 'Northwind Payments',
      location: 'Manchester, UK',
      start: 'Mar 2021',
      end: 'Present',
      details:
        'Led the move from a monolith to event-driven services, handling 40M transactions a month\nCut p95 checkout latency from 1.8s to 420ms through query and cache redesign\nMentored 5 engineers, two of whom were promoted to senior roles',
    },
    {
      role: 'Software Engineer',
      company: 'Brightline Analytics',
      location: 'Leeds, UK',
      start: 'Jul 2017',
      end: 'Feb 2021',
      details:
        'Built a streaming pipeline that reduced report freshness from 24 hours to 5 minutes\nIntroduced contract testing, cutting integration incidents by 60%',
    },
    {
      role: 'Junior Developer',
      company: 'Fernhill Digital',
      location: 'Leeds, UK',
      start: 'Sep 2015',
      end: 'Jun 2017',
      details: 'Delivered client web applications in Python and JavaScript for retail and public-sector customers',
    },
  ],
  projects: [
    {
      name: 'queue-lens',
      url: 'github.com/alexmorgan-example/queue-lens',
      details: 'Open-source dashboard for inspecting Kafka consumer lag, used by around 300 teams',
    },
  ],
  skills: [
    { category: 'Languages', items: 'Go, TypeScript, Python, SQL' },
    { category: 'Infrastructure', items: 'AWS, Kubernetes, Terraform, Kafka, PostgreSQL' },
    { category: 'Practices', items: 'System design, observability, incident response, mentoring' },
  ],
  education: [
    {
      degree: 'BSc Computer Science, First Class',
      school: 'University of Leeds',
      location: 'Leeds, UK',
      start: '2012',
      end: '2015',
      details: '',
    },
  ],
  certifications: [{ name: 'AWS Solutions Architect – Professional', issuer: 'Amazon Web Services', date: '2023' }],
  languages: [
    { name: 'English', level: 'Native' },
    { name: 'Spanish', level: 'Conversational' },
  ],
  research: [
    {
      title: 'Research Assistant, Distributed Systems Group',
      institution: 'University of Leeds',
      start: '2014',
      end: '2015',
      details: 'Evaluated consensus protocols under network partitions',
    },
  ],
  teaching: [
    {
      course: 'Guest Lecturer, Software Architecture',
      institution: 'University of Leeds',
      start: '2022',
      end: 'Present',
      details: 'Annual lectures on event-driven design for final-year students',
    },
  ],
  publications: [
    {
      title: 'Practical Backpressure in Event-Driven Payment Systems',
      authors: 'A. Morgan, R. Patel',
      venue: 'Example Systems Conference',
      year: '2023',
      url: '',
    },
  ],
  awards: [{ title: 'Engineering Excellence Award', issuer: 'Northwind Payments', year: '2022' }],
  references: [
    {
      name: 'Dr Sam Rivera',
      position: 'Head of Engineering',
      organization: 'Northwind Payments',
      contact: 'sam.rivera@example.com',
    },
  ],
};
