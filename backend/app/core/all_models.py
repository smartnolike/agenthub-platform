"""Import all ORM models so SQLAlchemy metadata & Alembic discover every table."""

from app.core.extensions import register_ee_models
from app.modules.agents.models import (  # noqa: F401
    Agent,
    AgentKnowledgeBinding,
    AgentMcpBinding,
    AgentSkillBinding,
    AgentToolBinding,
    AgentVersion,
)
from app.modules.billing.models import (  # noqa: F401
    BillingMonthlyRollup,
    TenantQuota,
    UsageLedger,
)
from app.modules.iam.models import (  # noqa: F401
    ApiKey,
    OidcProvider,
    Secret,
    Tenant,
    TenantMembership,
    User,
)
from app.modules.knowledge.models import (  # noqa: F401
    KnowledgeBase,
    KnowledgeChunk,
    KnowledgeDocument,
)
from app.modules.mcp.models import McpServer  # noqa: F401
from app.modules.models.models import ModelConfig, ModelProvider  # noqa: F401
from app.modules.observability.models import Span, Trace  # noqa: F401
from app.modules.runtime.models import AgentRun, Artifact, SandboxSession, Thread, ThreadMessage  # noqa: F401
from app.modules.skills.models import Skill, SkillVersion  # noqa: F401
from app.modules.tools.models import CustomTool  # noqa: F401

register_ee_models()
